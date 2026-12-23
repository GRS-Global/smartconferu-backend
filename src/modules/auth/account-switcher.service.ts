import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppException } from '../../core/errors/app.exception.js';
import { DatabaseService } from '../../core/database/database.service.js';
import { EmailRecipientsService } from '../../core/email/email-recipients.service.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import {
  AuthCookies,
  OTHER_REFRESH_COOKIE,
  REFRESH_COOKIE,
} from './auth-cookies.js';
import { AuthService, type SignInResult } from './auth.service.js';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service.js';
import { SessionsService } from './sessions.service.js';

/** How many accounts one browser may keep signed in at once (the active one and one more). */
export const MAX_ACCOUNTS = 2;

export interface AccountChoice {
  id: string;
  email: string;
  name: string;
  /** The account this browser is working as right now. */
  active: boolean;
}

/**
 * "Switch account": one browser keeps the account it works as in the usual refresh cookie and, at most, one more account parked in
 * its own cookie. Both stay real sessions; switching swaps them. Signing in as a second person never ends the first one's session.
 */
@Injectable()
export class AccountSwitcher {
  constructor(
    private readonly cookies: AuthCookies,
    private readonly sessions: SessionsService,
    private readonly auth: AuthService,
    private readonly database: DatabaseService,
    private readonly people: EmailRecipientsService,
    private readonly settings: PlatformSettingsService,
  ) {}

  /**
   * Call once a sign-in has succeeded, before its refresh cookie is set. A different person signing in on a browser that is already
   * signed in parks the account it was working as; a third account is refused (and its new session ended).
   */
  async beforeSignIn(
    req: Request,
    res: Response,
    session: SignInResult,
  ): Promise<void> {
    const activeToken = this.cookies.read(req, REFRESH_COOKIE);
    const otherToken = this.cookies.read(req, OTHER_REFRESH_COOKIE);
    if (!(await this.settings.multiAccountEnabled())) {
      // Switching is off: a browser keeps one account. A leftover parked cookie is ended and cleared; signing in works as it always did.
      if (otherToken) {
        const left = await this.sessions.peek(otherToken);
        if (left) {
          await this.sessions.revokeFamily(left.familyId, 'multi_account_off');
        }
        this.cookies.clear(res, OTHER_REFRESH_COOKIE);
      }
      return;
    }
    const active = activeToken ? await this.sessions.peek(activeToken) : null;
    const other = otherToken ? await this.sessions.peek(otherToken) : null;
    if (otherToken && !other) {
      this.cookies.clear(res, OTHER_REFRESH_COOKIE);
    }
    const newUser = session.user.id;
    if (active && active.userId !== newUser) {
      if (other && other.userId !== newUser) {
        const fresh = await this.sessions.familyOf(session.refreshToken);
        if (fresh) {
          await this.sessions.revokeFamily(fresh.familyId, 'account_limit');
        }
        throw AppException.businessRule(
          `You can stay signed in to ${MAX_ACCOUNTS} accounts on this browser. Sign out of one of them first.`,
        );
      }
      if (other) {
        await this.sessions.revokeFamily(other.familyId, 'replaced');
      }
      await this.sessions.setParked(active.familyId, true);
      this.cookies.setRefresh(
        res,
        activeToken!,
        active.expiresAt,
        active.persistent,
        OTHER_REFRESH_COOKIE,
      );
      return;
    }
    if (other && other.userId === newUser) {
      // Signing in again as the parked person: the new session replaces the parked one.
      await this.sessions.revokeFamily(other.familyId, 'replaced');
      this.cookies.clear(res, OTHER_REFRESH_COOKIE);
    }
  }

  /** The accounts this browser can work as: the active one (if its session is still good) and the parked one. */
  async list(
    req: Request,
  ): Promise<{ enabled: boolean; accounts: AccountChoice[] }> {
    const enabled = await this.settings.multiAccountEnabled();
    if (!enabled) {
      return { enabled, accounts: [] };
    }
    const activeToken = this.cookies.read(req, REFRESH_COOKIE);
    const otherToken = this.cookies.read(req, OTHER_REFRESH_COOKIE);
    const active = activeToken ? await this.sessions.peek(activeToken) : null;
    const other = otherToken ? await this.sessions.peek(otherToken) : null;
    const ids = [active?.userId, other?.userId].flatMap((x) => (x ? [x] : []));
    const found = await this.people.people(this.database.db, ids);
    const choice = (userId: string, isActive: boolean): AccountChoice[] => {
      const p = found.get(userId);
      return p
        ? [{ id: userId, email: p.email, name: p.name, active: isActive }]
        : [];
    };
    return {
      enabled,
      accounts: [
        ...(active ? choice(active.userId, true) : []),
        ...(other ? choice(other.userId, false) : []),
      ],
    };
  }

  /**
   * Makes the parked account the active one. The account it replaces (if its session is still good) is parked in its place.
   * Returns the new session and what to park, for the controller to set as cookies.
   */
  async switchToOther(
    req: Request,
    client: ClientInfo,
  ): Promise<{
    session: SignInResult;
    park: { token: string; expiresAt: Date; persistent: boolean } | null;
  }> {
    if (!(await this.settings.multiAccountEnabled())) {
      throw AppException.forbidden('Switching accounts is turned off.');
    }
    const otherToken = this.cookies.read(req, OTHER_REFRESH_COOKIE);
    const other = otherToken ? await this.sessions.peek(otherToken) : null;
    if (!otherToken || !other) {
      throw AppException.businessRule(
        'There is no other account signed in on this browser.',
      );
    }
    const activeToken = this.cookies.read(req, REFRESH_COOKIE);
    const active = activeToken ? await this.sessions.peek(activeToken) : null;
    const session = await this.auth.refresh(otherToken, client);
    await this.sessions.setParked(other.familyId, false);
    if (active) {
      await this.sessions.setParked(active.familyId, true);
    }
    return {
      session,
      park:
        activeToken && active
          ? {
              token: activeToken,
              expiresAt: active.expiresAt,
              persistent: active.persistent,
            }
          : null,
    };
  }

  /** Ends both sessions of this browser. */
  async signOutAll(req: Request, client: ClientInfo): Promise<void> {
    for (const name of [REFRESH_COOKIE, OTHER_REFRESH_COOKIE]) {
      await this.auth.signOut(this.cookies.read(req, name), client);
    }
  }
}
