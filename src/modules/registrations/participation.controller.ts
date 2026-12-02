import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Header,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../../core/auth/auth-user.js';
import { CurrentUser, Public } from '../../core/auth/auth.decorators.js';
import { Client, type ClientInfo } from '../../core/http/client-info.js';
import { SignedLinks } from '../../core/storage/signed-links.js';
import { fileResponse } from '../submissions/submissions.controller.js';
import {
  ParticipationResponse,
  ReceiptDataResponse,
  SaveParticipationDto,
} from './dto/receipt.dto.js';
import {
  MAX_PHOTO_BYTES,
  ParticipationService,
  type PhotoUpload,
} from './participation.service.js';
import { ReceiptSignaturesService } from './receipt-signatures.service.js';
import { ReceiptsService } from './receipts.service.js';

const SubmissionId = () => Param('submissionId', ParseUUIDPipe);

/** An author's participation form and receipts, on their paper page. */
@ApiTags('registrations')
@ApiBearerAuth()
@Controller('submissions/:submissionId')
export class ParticipationController {
  constructor(
    private readonly participation: ParticipationService,
    private readonly receipts: ReceiptsService,
  ) {}

  @Get('participation')
  @ApiOperation({
    summary:
      'The participation form of the paper for the signed-in author: whether they can fill it in, and what they sent',
  })
  @ApiOkResponse({ type: ParticipationResponse })
  get(
    @CurrentUser() user: AuthUser,
    @SubmissionId() submissionId: string,
  ): Promise<ParticipationResponse> {
    return this.participation.get(user, submissionId);
  }

  @Put('participation')
  @UseInterceptors(
    FileInterceptor('photo', {
      limits: { fileSize: MAX_PHOTO_BYTES + 1, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [
        'mode',
        'conferenceDate',
        'fullName',
        'email',
        'organization',
        'designation',
        'country',
        'contactNumber',
        'receiptName',
      ],
      properties: {
        mode: { type: 'string', enum: ['physical', 'virtual'] },
        conferenceDate: { type: 'string', example: '2026-12-07' },
        fullName: { type: 'string' },
        email: { type: 'string' },
        organization: { type: 'string' },
        designation: { type: 'string' },
        country: { type: 'string' },
        contactNumber: { type: 'string' },
        receiptName: { type: 'string' },
        travellingFrom: { type: 'string', description: 'Physical only' },
        photo: {
          type: 'string',
          format: 'binary',
          description:
            'JPG, PNG or WebP, 25 MB. Needed the first time; leave out to keep the one sent before.',
        },
      },
    },
  })
  @ApiOperation({
    summary:
      'Fill in (or change) the participation form: the author’s own fee must be Paid or Waived and the form open',
  })
  @ApiOkResponse({ type: ParticipationResponse })
  save(
    @CurrentUser() user: AuthUser,
    @SubmissionId() submissionId: string,
    @Body() dto: SaveParticipationDto,
    @UploadedFile() photo: PhotoUpload | undefined,
    @Client() client: ClientInfo,
  ): Promise<ParticipationResponse> {
    return this.participation.save(user, submissionId, dto, photo, client);
  }

  @Get('participation/photo')
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({ summary: 'The photograph the author sent with the form' })
  async photo(
    @CurrentUser() user: AuthUser,
    @SubmissionId() submissionId: string,
  ): Promise<StreamableFile> {
    return fileResponse(await this.participation.ownPhoto(user, submissionId));
  }

  @Get('participants/:participantId/receipt-data')
  @ApiOperation({
    summary:
      "What an author's receipt shows, for drawing it (chairs, and that author once told the paper is accepted)",
  })
  @ApiOkResponse({ type: ReceiptDataResponse })
  receipt(
    @CurrentUser() user: AuthUser,
    @SubmissionId() submissionId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<ReceiptDataResponse> {
    return this.receipts.forPaper(user, submissionId, participantId);
  }
}

/** A receipt by the link in its email, and the signature pictures receipts print (no sign-in; signed links). */
@ApiTags('registrations')
@Controller('receipts')
export class PublicReceiptsController {
  constructor(
    private readonly receipts: ReceiptsService,
    private readonly signatures: ReceiptSignaturesService,
    private readonly links: SignedLinks,
  ) {}

  @Public()
  @Get('signature-image/:id')
  @Header('Cache-Control', 'private, max-age=1800')
  @ApiProduces('image/png', 'image/jpeg', 'image/webp')
  @ApiOperation({
    summary:
      'The picture of a receipt signature, by the signed link (imageUrl) in the signature list and the receipt data; the link expires within the hour (404 after)',
  })
  async signatureImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('expires') expires?: string,
    @Query('signature') signature?: string,
  ): Promise<StreamableFile> {
    this.links.verify(`/receipts/signature-image/${id}`, expires, signature);
    const file = await this.signatures.image(id);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
    });
  }

  @Public()
  @Get(':token')
  @ApiOperation({
    summary:
      'What a receipt shows, by the random key of the link in its email (no sign-in)',
  })
  @ApiOkResponse({ type: ReceiptDataResponse })
  byToken(@Param('token') token: string): Promise<ReceiptDataResponse> {
    return this.receipts.byToken(token);
  }
}
