import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import type { Request } from 'express';
import { DatabaseService } from '../database/database.service.js';
import {
  certificateAssets,
  certificateDesigns,
  certificateDistributions,
  certificateSignatures,
  conferenceMembers,
  conferences,
  issuedCertificates,
  pendingReviewAssignments,
  reviewAssignments,
  reviewExtensionRequests,
  reviews,
  submissions,
  users,
} from '../database/schema/index.js';
import type { Env } from '../../config/env.js';
import { licenseExpiryOf } from '../plan/license-expiry.js';
import { AppException, ErrorCode } from '../errors/app.exception.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A conference whose license date has passed is read-only the same way (LICENSE_EXPIRY_READ_ONLY, error LICENSE_EXPIRED). A conference a Super Admin suspended is read-only for everyone else: no change goes through for
 * anything inside it (its settings, team, CFP, papers, reviews, certificates, files). The conference is
 * found from the route's :conferenceId (id or slug), :submissionId, :assignmentId or :reviewId, or,
 * for the routes that name only a certificate, an extension request, a waiting assignment, an
 * invitation or a file upload, from that record (see `conferenceOfRecord`). Reading still
 * works, a person may still turn an invitation down, and the admin console (/admin/…) and super
 * admins in a verified session are not limited.
 */
@Injectable()
export class SuspensionGuard implements CanActivate {
  private readonly licenseReadOnly: boolean;

  constructor(
    private readonly database: DatabaseService,
    config: ConfigService<Env, true>,
  ) {
    this.licenseReadOnly = config.get('LICENSE_EXPIRY_READ_ONLY', {
      infer: true,
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (READS.has(request.method) || request.path.includes('/admin/')) {
      return true;
    }
    const conferenceId =
      (await this.conferenceOf(request.params ?? {})) ??
      (await this.conferenceOfRecord(request));
    if (!conferenceId) {
      return true;
    }
    const [row] = await this.database.db
      .select({
        suspendedAt: conferences.suspendedAt,
        acronym: conferences.acronym,
        details: conferences.details,
        createdAt: conferences.createdAt,
        endDate: conferences.endDate,
      })
      .from(conferences)
      .where(eq(conferences.id, conferenceId));
    if (!row) {
      return true;
    }
    // Once the license date has passed the conference is read-only too, except asking for it to be extended.
    const expired =
      this.licenseReadOnly &&
      !/\/license-request\/?$/.test(request.path) &&
      licenseExpiryOf(row).expiry < new Date().toISOString().slice(0, 10);
    if (!row.suspendedAt && !expired) {
      return true;
    }
    if (request.user?.mfa) {
      const [me] = await this.database.db
        .select({ isSuperAdmin: users.isSuperAdmin })
        .from(users)
        .where(eq(users.id, request.user.id));
      if (me?.isSuperAdmin) {
        return true;
      }
    }
    if (!row.suspendedAt) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.LICENSE_EXPIRED,
        `The license of ${row.acronym} has expired, so it is read-only: nothing can be changed, but everything can still be viewed and downloaded. The chair can ask for the license to be extended.`,
      );
    }
    throw new AppException(
      HttpStatus.FORBIDDEN,
      ErrorCode.CONFERENCE_SUSPENDED,
      `${row.acronym} is suspended by Smartconferu, so nothing can be changed in it for now. Contact support@smartconferu.com.`,
    );
  }

  /**
   * The routes that carry no conference in their address: found from the record they name
   * (a certificate design / distribution / signature / picture / issued certificate, an
   * extension request, a paper waiting for an invited reviewer, an invitation to accept) or, for
   * file uploads, from the conferenceId / submissionId in the query.
   */
  private async conferenceOfRecord(request: Request): Promise<string | null> {
    const path = request.path;
    const db = this.database.db;
    const id = (rx: RegExp): string | null => {
      const m = rx.exec(path);
      return m && UUID.test(m[1]) ? m[1] : null;
    };
    const certificateTables = [
      [/\/certificate-designs\/([^/]+)/, certificateDesigns],
      [/\/certificate-distributions\/([^/]+)/, certificateDistributions],
      [/\/certificate-signatures\/([^/]+)/, certificateSignatures],
      [/\/certificate-assets\/([^/]+)/, certificateAssets],
    ] as const;
    for (const [rx, table] of certificateTables) {
      const value = id(rx);
      if (value) {
        const [row] = await db
          .select({ id: table.conferenceId })
          .from(table)
          .where(eq(table.id, value));
        return row?.id ?? null;
      }
    }
    const serial =
      /\/certificates\/issued\/([^/]+)\/(?:revoke|resend|reissue)\/?$/.exec(
        path,
      )?.[1];
    if (serial) {
      const [row] = await db
        .select({ id: issuedCertificates.conferenceId })
        .from(issuedCertificates)
        .where(eq(issuedCertificates.serial, decodeURIComponent(serial)));
      return row?.id ?? null;
    }
    const extensionId = id(/\/extension-requests\/([^/]+)\/decision\/?$/);
    if (extensionId) {
      const [row] = await db
        .select({ id: submissions.conferenceId })
        .from(reviewExtensionRequests)
        .innerJoin(
          reviewAssignments,
          eq(reviewAssignments.id, reviewExtensionRequests.assignmentId),
        )
        .innerJoin(
          submissions,
          eq(submissions.id, reviewAssignments.submissionId),
        )
        .where(eq(reviewExtensionRequests.id, extensionId));
      return row?.id ?? null;
    }
    const pendingId = id(/\/pending-assignments\/([^/]+)\/?$/);
    if (pendingId) {
      const [row] = await db
        .select({ id: submissions.conferenceId })
        .from(pendingReviewAssignments)
        .innerJoin(
          submissions,
          eq(submissions.id, pendingReviewAssignments.submissionId),
        )
        .where(eq(pendingReviewAssignments.id, pendingId));
      return row?.id ?? null;
    }
    // Turning an invitation down is still allowed; joining a suspended conference is not.
    const memberId = id(/\/invitations\/([^/]+)\/accept\/?$/);
    if (memberId) {
      const [row] = await db
        .select({ id: conferenceMembers.conferenceId })
        .from(conferenceMembers)
        .where(eq(conferenceMembers.id, memberId));
      return row?.id ?? null;
    }
    // File uploads and the conference logo: the conference is in the query.
    if (/\/files(?:\/conference-logo)?\/?$/.test(path)) {
      const { conferenceId, submissionId } = request.query;
      if (typeof conferenceId === 'string' && conferenceId) {
        return this.conferenceOf({ conferenceId });
      }
      if (typeof submissionId === 'string' && submissionId) {
        return this.conferenceOf({ submissionId });
      }
    }
    return null;
  }

  private async conferenceOf(
    params: Record<string, string | string[] | undefined>,
  ): Promise<string | null> {
    const one = (v: string | string[] | undefined) =>
      typeof v === 'string' ? v : undefined;
    const db = this.database.db;
    const conferenceId = one(params.conferenceId);
    const submissionId = one(params.submissionId);
    const assignmentId = one(params.assignmentId);
    const reviewId = one(params.reviewId);
    if (conferenceId) {
      if (UUID.test(conferenceId)) return conferenceId;
      const [row] = await db
        .select({ id: conferences.id })
        .from(conferences)
        .where(eq(conferences.slug, conferenceId.toLowerCase()));
      return row?.id ?? null;
    }
    if (submissionId && UUID.test(submissionId)) {
      const [row] = await db
        .select({ id: submissions.conferenceId })
        .from(submissions)
        .where(eq(submissions.id, submissionId));
      return row?.id ?? null;
    }
    const byAssignment =
      assignmentId && UUID.test(assignmentId) ? assignmentId : null;
    const byReview = reviewId && UUID.test(reviewId) ? reviewId : null;
    if (byAssignment || byReview) {
      const [row] = await db
        .select({ id: submissions.conferenceId })
        .from(reviewAssignments)
        .innerJoin(
          submissions,
          eq(submissions.id, reviewAssignments.submissionId),
        )
        .leftJoin(reviews, eq(reviews.assignmentId, reviewAssignments.id))
        .where(
          byAssignment
            ? eq(reviewAssignments.id, byAssignment)
            : eq(reviews.id, byReview!),
        )
        .limit(1);
      return row?.id ?? null;
    }
    return null;
  }
}
