import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../core/auth/auth-user.js';
import type { Tx } from '../../core/database/database.types.js';

export type AfterScreening = (
  tx: Tx,
  submissionId: string,
  actor: AuthUser,
) => Promise<void>;

/**
 * Lets the review module hear that a paper's screening changed (a screening record saved, a stage
 * recorded, a new version arrived) without the submissions module depending on it: when a revised
 * version has cleared the checks, the next review round can start.
 */
@Injectable()
export class ScreeningHooks {
  private readonly handlers: AfterScreening[] = [];

  register(handler: AfterScreening): void {
    this.handlers.push(handler);
  }

  /** Call inside the transaction that changed the screening. */
  async afterScreening(
    tx: Tx,
    submissionId: string,
    actor: AuthUser,
  ): Promise<void> {
    for (const handler of this.handlers) {
      await handler(tx, submissionId, actor);
    }
  }
}
