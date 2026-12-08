import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { aliasedTable, and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { PasswordService } from '../../core/auth/password.service.js';
import {
  normalizeEmail,
  randomToken,
  sha256,
} from '../../core/auth/secrets.js';
import { DatabaseService } from '../../core/database/database.service.js';
import type { Executor } from '../../core/database/database.types.js';
import {
  adminInvites,
  profileDetails,
  profiles,
  sessions,
  userMfa,
  users,
} from '../../core/database/schema/index.js';
import { EmailService } from '../../core/email/email.service.js';
import { renderEmail } from '../../core/email/layout.js';
import { AppException, ErrorCode } from '../../core/errors/app.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { Env } from '../../config/env.js';
import type {
  AcceptAdminInviteDto,
  AdminInvitePreview,
  AdminTeamInvite,
  AdminTeamMember,
  AdminTeamResponse,
  InviteAdminDto,
} from './dto/admin-team.dto.js';

/** How long an invitation link works. */
export const ADMIN_INVITE_DAYS = 7;

const fullName = (
  first: string | null,
  last: string | null,
  fallback: string,
) => [first, last].filter((x) => x && x.trim()).join(' ') || fallback;

/**
 * The admins of the console. A main admin (today's admins) adds admins: an existing user by their
 * email, or a new person. Admin access starts only when the person opens the emailed link: a new
 * person chooses a password there (the account is created then, its email confirmed); an existing
 * user accepts and keeps using the user app as before. A main admin can resend or cancel an
 * invitation and take an admin's access away. Admins added this way can't do any of that.
 */
@Injectable()
export class AdminTeamService {
  private readonly appUrl: string;

  constructor(
    private readonly database: DatabaseService,
    private readonly passwords: PasswordService,
    private readonly email: EmailService,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true }).replace(/\/+$/, '');
  }

  private async isMain(
    userId: string,
    executor: Executor = this.database.db,
  ): Promise<boolean> {
    const [row] = await executor
      .select({ main: users.isMainAdmin, admin: users.isSuperAdmin })
      .from(users)
      .where(eq(users.id, userId));
    return row?.admin === true && row.main;
  }

  private async requireMain(admin: AuthUser, executor?: Executor) {
    if (!(await this.isMain(admin.id, executor))) {
      throw AppException.forbidden(
        'Only a main admin can add admins, change invitations or take admin access away.',
      );
    }
  }

  /** Everyone with admin access, and the invitations still open. */
  async team(admin: AuthUser): Promise<AdminTeamResponse> {
    const db = this.database.db;
    const canManage = await this.isMain(admin.id);
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        status: users.status,
        mainAdmin: users.isMainAdmin,
        adminOnly: users.adminOnly,
        lastSignInAt: users.lastSignInAt,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        photoPath: profiles.photoPath,
        twoStepOn: sql<boolean>`${userMfa.enabledAt} is not null`,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .leftJoin(userMfa, eq(userMfa.userId, users.id))
      .where(eq(users.isSuperAdmin, true));
    const inviter = aliasedTable(profiles, 'inviter');
    const ids = rows.map((r) => r.id);
    const accepted =
      ids.length === 0
        ? []
        : await db
            .select({
              userId: adminInvites.userId,
              acceptedAt: adminInvites.acceptedAt,
              byFirst: inviter.firstName,
              byLast: inviter.lastName,
            })
            .from(adminInvites)
            .leftJoin(inviter, eq(inviter.id, adminInvites.invitedBy))
            .where(
              and(
                inArray(adminInvites.userId, ids),
                sql`${adminInvites.acceptedAt} is not null`,
              ),
            )
            .orderBy(desc(adminInvites.acceptedAt));
    const joined = new Map<string, (typeof accepted)[number]>();
    for (const a of accepted) {
      if (a.userId && !joined.has(a.userId)) {
        joined.set(a.userId, a);
      }
    }
    const admins: AdminTeamMember[] = rows
      .map((r) => {
        const j = joined.get(r.id);
        return {
          id: r.id,
          name: fullName(r.firstName, r.lastName, r.email ?? 'Admin'),
          email: r.email,
          photoPath: r.photoPath,
          mainAdmin: r.mainAdmin,
          alsoUser: !r.adminOnly,
          twoStepOn: r.twoStepOn,
          status: r.status,
          lastSignInAt: r.lastSignInAt?.toISOString() ?? null,
          adminSince: j?.acceptedAt?.toISOString() ?? null,
          addedBy: j ? fullName(j.byFirst, j.byLast, 'An admin') : null,
        };
      })
      .sort(
        (a, b) =>
          Number(b.mainAdmin) - Number(a.mainAdmin) ||
          a.name.localeCompare(b.name),
      );
    const open = await db
      .select({
        id: adminInvites.id,
        email: adminInvites.email,
        firstName: adminInvites.firstName,
        lastName: adminInvites.lastName,
        userId: adminInvites.userId,
        createdAt: adminInvites.createdAt,
        expiresAt: adminInvites.expiresAt,
        byFirst: inviter.firstName,
        byLast: inviter.lastName,
      })
      .from(adminInvites)
      .leftJoin(inviter, eq(inviter.id, adminInvites.invitedBy))
      .where(
        and(isNull(adminInvites.acceptedAt), isNull(adminInvites.cancelledAt)),
      )
      .orderBy(desc(adminInvites.createdAt));
    const now = Date.now();
    const invites: AdminTeamInvite[] = open.map((i) => ({
      id: i.id,
      email: i.email,
      name: fullName(i.firstName, i.lastName, i.email),
      existingUser: i.userId !== null,
      invitedBy:
        i.byFirst || i.byLast ? fullName(i.byFirst, i.byLast, '') : null,
      sentAt: i.createdAt.toISOString(),
      expiresAt: i.expiresAt.toISOString(),
      expired: i.expiresAt.getTime() < now,
    }));
    return { canManage, admins, invites };
  }

  /** Adds an admin: emails the invitation link. Nothing changes for the person until they accept. */
  async invite(
    admin: AuthUser,
    dto: InviteAdminDto,
    client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    const email = normalizeEmail(dto.email);
    await this.database.transaction(async (tx) => {
      await this.requireMain(admin, tx);
      const [existing] = await tx
        .select({
          id: users.id,
          status: users.status,
          isSuperAdmin: users.isSuperAdmin,
          firstName: profiles.firstName,
          lastName: profiles.lastName,
        })
        .from(users)
        .leftJoin(profiles, eq(profiles.id, users.id))
        .where(sql`lower(${users.email}) = ${email}`);
      if (existing?.isSuperAdmin) {
        throw AppException.conflict('This person is already an admin.');
      }
      if (existing && existing.status !== 'active') {
        throw AppException.businessRule(
          'This account is suspended. Reactivate it first, then make it admin.',
        );
      }
      const [open] = await tx
        .select({ id: adminInvites.id })
        .from(adminInvites)
        .where(
          and(
            sql`lower(${adminInvites.email}) = ${email}`,
            isNull(adminInvites.acceptedAt),
            isNull(adminInvites.cancelledAt),
          ),
        );
      if (open) {
        throw AppException.conflict(
          'An invitation to this address is already waiting. Resend it instead.',
        );
      }
      const firstName = existing
        ? (existing.firstName ?? '')
        : (dto.firstName ?? '');
      const lastName = existing
        ? (existing.lastName ?? '')
        : (dto.lastName ?? '');
      if (!existing && !firstName) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          ErrorCode.VALIDATION_FAILED,
          'Enter their first name.',
          [{ field: 'firstName', errors: ['required for a new person'] }],
        );
      }
      const token = randomToken();
      const [row] = await tx
        .insert(adminInvites)
        .values({
          email,
          firstName,
          lastName,
          userId: existing?.id ?? null,
          invitedBy: admin.id,
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + ADMIN_INVITE_DAYS * 86_400_000),
        })
        .returning({ id: adminInvites.id });
      await this.audit.record(
        {
          action: 'admin.invited',
          actorId: admin.id,
          entityType: 'admin_invite',
          entityId: row.id,
          client,
          data: { email, existingUser: existing !== undefined },
        },
        tx,
      );
      const by = await this.nameOf(admin.id, tx);
      this.database.afterCommit(tx, () =>
        this.sendInvite(email, by, existing !== undefined, token),
      );
    });
    return this.team(admin);
  }

  /** A new link (the old one stops working) and a fresh week. */
  async resend(
    admin: AuthUser,
    inviteId: string,
    client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    await this.database.transaction(async (tx) => {
      await this.requireMain(admin, tx);
      const token = randomToken();
      const [row] = await tx
        .update(adminInvites)
        .set({
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + ADMIN_INVITE_DAYS * 86_400_000),
        })
        .where(
          and(
            eq(adminInvites.id, inviteId),
            isNull(adminInvites.acceptedAt),
            isNull(adminInvites.cancelledAt),
          ),
        )
        .returning({ email: adminInvites.email, userId: adminInvites.userId });
      if (!row) {
        throw AppException.notFound('The invitation');
      }
      await this.audit.record(
        {
          action: 'admin.invite_resent',
          actorId: admin.id,
          entityType: 'admin_invite',
          entityId: inviteId,
          client,
          data: { email: row.email },
        },
        tx,
      );
      const by = await this.nameOf(admin.id, tx);
      this.database.afterCommit(tx, () =>
        this.sendInvite(row.email, by, row.userId !== null, token),
      );
    });
    return this.team(admin);
  }

  async cancel(
    admin: AuthUser,
    inviteId: string,
    client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    await this.database.transaction(async (tx) => {
      await this.requireMain(admin, tx);
      const [row] = await tx
        .update(adminInvites)
        .set({ cancelledAt: new Date() })
        .where(
          and(
            eq(adminInvites.id, inviteId),
            isNull(adminInvites.acceptedAt),
            isNull(adminInvites.cancelledAt),
          ),
        )
        .returning({ email: adminInvites.email });
      if (!row) {
        throw AppException.notFound('The invitation');
      }
      await this.audit.record(
        {
          action: 'admin.invite_cancelled',
          actorId: admin.id,
          entityType: 'admin_invite',
          entityId: inviteId,
          client,
          data: { email: row.email },
        },
        tx,
      );
    });
    return this.team(admin);
  }

  /** Takes admin access away: their console sessions end. An account made admin from a user stays a user. */
  async remove(
    admin: AuthUser,
    userId: string,
    client: ClientInfo,
  ): Promise<AdminTeamResponse> {
    await this.database.transaction(async (tx) => {
      await this.requireMain(admin, tx);
      if (userId === admin.id) {
        throw AppException.businessRule(
          "You can't take away your own admin access.",
        );
      }
      const [target] = await tx
        .select({
          email: users.email,
          isSuperAdmin: users.isSuperAdmin,
          isMainAdmin: users.isMainAdmin,
        })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!target?.isSuperAdmin) {
        throw AppException.notFound('The admin');
      }
      if (target.isMainAdmin) {
        throw AppException.forbidden(
          "A main admin's access can't be taken away here.",
        );
      }
      await tx
        .update(users)
        .set({ isSuperAdmin: false, adminOnly: false, updatedAt: new Date() })
        .where(eq(users.id, userId));
      // Every session ends, so no console session outlives the access.
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revokedReason: 'admin_removed' })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
      await this.audit.record(
        {
          action: 'admin.removed',
          actorId: admin.id,
          entityType: 'user',
          entityId: userId,
          client,
          data: { email: target.email },
        },
        tx,
      );
      if (target.email) {
        const to = target.email;
        this.database.afterCommit(tx, () =>
          this.email.sendQuietly(
            renderEmail({
              to,
              subject: 'Your Smartconferu admin access has ended',
              heading: 'Your admin access has ended',
              paragraphs: [
                'A main admin took away your access to the Smartconferu admin console.',
                'If you also use Smartconferu as an author, reviewer or chair, that account works as before.',
              ],
            }),
          ),
        );
      }
    });
    return this.team(admin);
  }

  /** What the invitation page shows before it is accepted. */
  async preview(token: string): Promise<AdminInvitePreview> {
    const invite = await this.openInvite(token, this.database.db);
    const user = await this.accountFor(invite, this.database.db);
    return {
      email: invite.email,
      name: fullName(invite.firstName, invite.lastName, invite.email),
      invitedBy: invite.invitedBy
        ? await this.nameOf(invite.invitedBy, this.database.db)
        : null,
      existingAccount: user !== undefined,
      needsPassword: !user?.passwordHash,
    };
  }

  /** Accepts: the account gets admin access (a new person's account is created), its email confirmed. */
  async accept(
    dto: AcceptAdminInviteDto,
    client: ClientInfo,
  ): Promise<{ email: string }> {
    return this.database.transaction(async (tx) => {
      const invite = await this.openInvite(dto.token, tx, true);
      const user = await this.accountFor(invite, tx);
      if (user && user.status !== 'active') {
        throw AppException.forbidden(
          'This account is suspended. Please contact Smartconferu support.',
        );
      }
      const needsPassword = !user?.passwordHash;
      let passwordHash: string | undefined;
      if (needsPassword) {
        if (!dto.password) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            ErrorCode.VALIDATION_FAILED,
            'Choose a password.',
            [{ field: 'password', errors: ['required'] }],
          );
        }
        const weakness = this.passwords.weakness(dto.password, invite.email);
        if (weakness) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            ErrorCode.AUTH_WEAK_PASSWORD,
            weakness,
          );
        }
        passwordHash = await this.passwords.hash(dto.password);
      }
      let userId: string;
      if (user) {
        userId = user.id;
        await tx
          .update(users)
          .set({
            isSuperAdmin: true,
            isMainAdmin: false,
            emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
            ...(passwordHash ? { passwordHash } : {}),
            updatedAt: new Date(),
          })
          .where(eq(users.id, user.id));
      } else {
        const [created] = await tx
          .insert(users)
          .values({
            email: invite.email,
            passwordHash,
            emailVerifiedAt: new Date(),
            isSuperAdmin: true,
            adminOnly: true,
          })
          .returning({ id: users.id });
        userId = created.id;
        await tx.insert(profiles).values({
          id: userId,
          firstName: invite.firstName,
          lastName: invite.lastName,
        });
        await tx.insert(profileDetails).values({ userId, data: {} });
      }
      await tx
        .update(adminInvites)
        .set({ acceptedAt: new Date(), userId })
        .where(eq(adminInvites.id, invite.id));
      await this.audit.record(
        {
          action: 'admin.joined',
          actorId: userId,
          entityType: 'user',
          entityId: userId,
          client,
          data: { email: invite.email, invitedBy: invite.invitedBy },
        },
        tx,
      );
      return { email: invite.email };
    });
  }

  private async openInvite(token: string, executor: Executor, lock = false) {
    const query = executor
      .select()
      .from(adminInvites)
      .where(
        and(
          eq(adminInvites.tokenHash, sha256(token)),
          isNull(adminInvites.acceptedAt),
          isNull(adminInvites.cancelledAt),
        ),
      );
    const [invite] = lock ? await query.for('update') : await query;
    if (!invite || invite.expiresAt.getTime() < Date.now()) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.AUTH_INVALID_LINK,
        'This invitation has expired or was already used. Ask a main admin to send a new one.',
      );
    }
    return invite;
  }

  /** The account the invitation is for: the one named on it, else one that signed up with the address since. */
  private async accountFor(
    invite: { userId: string | null; email: string },
    executor: Executor,
  ) {
    const [user] = await executor
      .select({
        id: users.id,
        status: users.status,
        passwordHash: users.passwordHash,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(
        invite.userId
          ? eq(users.id, invite.userId)
          : sql`lower(${users.email}) = ${invite.email.toLowerCase()}`,
      );
    return user;
  }

  private async nameOf(userId: string, executor: Executor): Promise<string> {
    const [row] = await executor
      .select({
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        email: users.email,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.id, users.id))
      .where(eq(users.id, userId));
    return fullName(
      row?.firstName ?? null,
      row?.lastName ?? null,
      'A Smartconferu admin',
    );
  }

  private sendInvite(
    to: string,
    by: string,
    existingUser: boolean,
    token: string,
  ): Promise<void> {
    const url = `${this.appUrl}/super-admin/accept-invite?token=${encodeURIComponent(token)}`;
    return this.email.sendQuietly(
      renderEmail({
        to,
        subject: 'You are invited to the Smartconferu admin console',
        heading: 'Join the Smartconferu admin console',
        paragraphs: [
          `${by} added you as an admin of Smartconferu.`,
          existingUser
            ? 'Accept the invitation, then sign in to the admin console with your usual email and password. Your Smartconferu account works as before.'
            : 'Accept the invitation and choose your password. Then sign in to the admin console with this email address.',
        ],
        button: { label: 'Accept the invitation', url },
        footnote: `The link works once and expires in ${ADMIN_INVITE_DAYS} days. If you weren't expecting this, you can ignore this email.`,
      }),
    );
  }
}
