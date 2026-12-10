import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
  Patch,
  Post,
  Put,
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
import { CurrentUser } from '../../core/auth/auth.decorators.js';
import { Client, type ClientInfo } from '../../core/http/client-info.js';
import { ConferenceRef } from '../../core/http/conference-ref.pipe.js';
import {
  MAX_RECEIPT_BYTES,
  type ReceiptUpload,
} from '../submissions/payment-receipts.service.js';
import { fileResponse } from '../submissions/submissions.controller.js';
import type { UploadedImage } from '../certificates/image-kinds.js';
import {
  ParticipantResponse,
  RegistrationImportDto,
  RegistrationRowsQuery,
  RegistrationRowsResponse,
  RegistrationImportResponse,
  SaveParticipantDto,
} from './dto/participant.dto.js';
import {
  CreateReceiptDesignDto,
  CreateReceiptSignatureDto,
  ReceiptDesignResponse,
  UpdateReceiptDesignDto,
  ParticipationAnswers,
  ReceiptSignatureResponse,
  ReceiptDataResponse,
  RegistrationSettingsResponse,
  SaveRegistrationSettingsDto,
  SendReceiptsDto,
  SendReceiptsResponse,
} from './dto/receipt.dto.js';
import { ParticipantsService } from './participants.service.js';
import { ParticipationService } from './participation.service.js';
import {
  RECEIPT_SIGNATURE_MAX_BYTES,
  ReceiptSignaturesService,
} from './receipt-signatures.service.js';
import { ReceiptDesignsService } from './receipt-designs.service.js';
import { ReceiptsService } from './receipts.service.js';
import { RegistrationImportService } from './registration-import.service.js';

/** Registrations with their payments (authors of accepted papers, participants without a paper) and imports (chairs). */
@ApiTags('registrations')
@ApiBearerAuth()
@Controller('conferences/:conferenceId')
export class ParticipantsController {
  constructor(
    private readonly participants: ParticipantsService,
    private readonly imports: RegistrationImportService,
    private readonly receipts: ReceiptsService,
    private readonly participation: ParticipationService,
    private readonly signatures: ReceiptSignaturesService,
    private readonly designs: ReceiptDesignsService,
  ) {}

  @Get('receipt-designs')
  @ApiOperation({
    summary:
      "The conference's payment-receipt designs, and which one is in use (chairs)",
  })
  @ApiOkResponse({ type: [ReceiptDesignResponse] })
  receiptDesigns(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<ReceiptDesignResponse[]> {
    return this.designs.list(user, conferenceId);
  }

  @Post('receipt-designs')
  @ApiOperation({
    summary:
      'Add a receipt design (chairs): from a template, or a copy of another. The first one is in use.',
  })
  @ApiOkResponse({ type: ReceiptDesignResponse })
  addReceiptDesign(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: CreateReceiptDesignDto,
    @Client() client: ClientInfo,
  ): Promise<ReceiptDesignResponse> {
    return this.designs.create(user, conferenceId, dto, client);
  }

  @Patch('receipt-designs/:designId')
  @ApiOperation({
    summary:
      "Save a receipt design's name and / or document (chairs; the studio saves as the chair edits)",
  })
  @ApiOkResponse({ type: ReceiptDesignResponse })
  saveReceiptDesign(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('designId', ParseUUIDPipe) designId: string,
    @Body() dto: UpdateReceiptDesignDto,
    @Client() client: ClientInfo,
  ): Promise<ReceiptDesignResponse> {
    return this.designs.update(user, conferenceId, designId, dto, client);
  }

  @Post('receipt-designs/:designId/use')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Make it the design every receipt uses (chairs)',
  })
  @ApiOkResponse({ type: ReceiptDesignResponse })
  useReceiptDesign(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('designId', ParseUUIDPipe) designId: string,
    @Client() client: ClientInfo,
  ): Promise<ReceiptDesignResponse> {
    return this.designs.use(user, conferenceId, designId, client);
  }

  @Delete('receipt-designs/:designId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a receipt design (chairs; not the one in use)',
  })
  removeReceiptDesign(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('designId', ParseUUIDPipe) designId: string,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.designs.remove(user, conferenceId, designId, client);
  }

  @Get('receipt-signatures')
  @ApiOperation({
    summary:
      "The signatures the conference prints on its payment receipts (chairs; its own, not the certificates')",
  })
  @ApiOkResponse({ type: [ReceiptSignatureResponse] })
  receiptSignatures(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<ReceiptSignatureResponse[]> {
    return this.signatures.list(user, conferenceId);
  }

  @Post('receipt-signatures')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: RECEIPT_SIGNATURE_MAX_BYTES + 1, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'file'],
      properties: {
        name: { type: 'string' },
        designation: { type: 'string' },
        file: {
          type: 'string',
          format: 'binary',
          description: 'PNG (transparent works best), JPG or WebP, 1 MB',
        },
      },
    },
  })
  @ApiOperation({
    summary:
      'Add a receipt signature (chairs). The first one becomes the default.',
  })
  @ApiOkResponse({ type: ReceiptSignatureResponse })
  addReceiptSignature(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: CreateReceiptSignatureDto,
    @UploadedFile() file: UploadedImage | undefined,
    @Client() client: ClientInfo,
  ): Promise<ReceiptSignatureResponse> {
    return this.signatures.create(user, conferenceId, dto, file, client);
  }

  @Post('receipt-signatures/:signatureId/default')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Make a receipt signature the default: payments without a chosen one print it (chairs). Returns the list.',
  })
  @ApiOkResponse({ type: [ReceiptSignatureResponse] })
  defaultReceiptSignature(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('signatureId', ParseUUIDPipe) signatureId: string,
    @Client() client: ClientInfo,
  ): Promise<ReceiptSignatureResponse[]> {
    return this.signatures.makeDefault(user, conferenceId, signatureId, client);
  }

  @Delete('receipt-signatures/:signatureId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Remove a receipt signature (chairs). Payments that chose it print the default one.',
  })
  removeReceiptSignature(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('signatureId', ParseUUIDPipe) signatureId: string,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.signatures.remove(user, conferenceId, signatureId, client);
  }

  @Get('registration-settings')
  @ApiOperation({
    summary:
      "The conference's registration settings: organiser, receipt template, participation form (chairs)",
  })
  @ApiOkResponse({ type: RegistrationSettingsResponse })
  settings(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<RegistrationSettingsResponse> {
    return this.receipts.settings(user, conferenceId);
  }

  @Put('registration-settings')
  @ApiOperation({ summary: 'Save the registration settings (chairs)' })
  @ApiOkResponse({ type: RegistrationSettingsResponse })
  saveSettings(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: SaveRegistrationSettingsDto,
    @Client() client: ClientInfo,
  ): Promise<RegistrationSettingsResponse> {
    return this.receipts.saveSettings(user, conferenceId, dto, client);
  }

  @Post('receipts/send')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Email the receipts of these registrations (chairs). Each must be Paid; the email links to the receipt.',
  })
  @ApiOkResponse({ type: SendReceiptsResponse })
  sendReceipts(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: SendReceiptsDto,
    @Client() client: ClientInfo,
  ): Promise<SendReceiptsResponse> {
    return this.receipts.send(user, conferenceId, dto.participantIds, client);
  }

  @Get('participants/:participantId/receipt-data')
  @ApiOperation({
    summary:
      'What the receipt of a paid fee shows, for drawing it with the chosen template (chairs)',
  })
  @ApiOkResponse({ type: ReceiptDataResponse })
  receiptData(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<ReceiptDataResponse> {
    return this.receipts.forChair(user, conferenceId, participantId);
  }

  @Get('participants/:participantId/participation')
  @ApiOperation({
    summary:
      "An author's participation form (chairs; null while not filled in)",
  })
  @ApiOkResponse({ type: ParticipationAnswers })
  participationForm(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<ParticipationAnswers | null> {
    return this.participation.forChair(user, conferenceId, participantId);
  }

  @Get('participants/:participantId/participation/photo')
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({
    summary: "The photograph of an author's participation form (chairs)",
  })
  async participationPhoto(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<StreamableFile> {
    return fileResponse(
      await this.participation.photoForChair(user, conferenceId, participantId),
    );
  }

  @Get('participants')
  @ApiOperation({ summary: "The conference's participants (chairs)" })
  @ApiOkResponse({ type: [ParticipantResponse] })
  list(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
  ): Promise<ParticipantResponse[]> {
    return this.participants.list(user, conferenceId);
  }

  @Get('registration-rows')
  @ApiOperation({
    summary:
      'The Registration page one page of papers at a time: accepted papers with their authors and records, filters and the conference figures (chairs)',
  })
  @ApiOkResponse({ type: RegistrationRowsResponse })
  registrationRows(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Query() query: RegistrationRowsQuery,
  ): Promise<RegistrationRowsResponse> {
    return this.participants.registrationRows(user, conferenceId, query);
  }

  @Post('participants')
  @ApiOperation({ summary: 'Add a participant (chairs). No email is sent.' })
  @ApiOkResponse({ type: ParticipantResponse })
  create(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: SaveParticipantDto,
    @Client() client: ClientInfo,
  ): Promise<ParticipantResponse> {
    return this.participants.create(user, conferenceId, dto, client);
  }

  @Put('participants/:participantId')
  @ApiOperation({ summary: 'Change a participant (chairs)' })
  @ApiOkResponse({ type: ParticipantResponse })
  update(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
    @Body() dto: SaveParticipantDto,
    @Client() client: ClientInfo,
  ): Promise<ParticipantResponse> {
    return this.participants.update(
      user,
      conferenceId,
      participantId,
      dto,
      client,
    );
  }

  @Delete('participants/:participantId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a participant (chairs)' })
  remove(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
    @Client() client: ClientInfo,
  ): Promise<void> {
    return this.participants.remove(user, conferenceId, participantId, client);
  }

  @Post('participants/:participantId/receipt')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_RECEIPT_BYTES + 1, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary:
      "Attach a file to a paid fee, e.g. the payer's proof of payment (chairs; PDF, JPG, PNG or WebP, 10 MB; the fee must be Paid)",
  })
  @ApiOkResponse({ type: ParticipantResponse })
  uploadReceipt(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
    @UploadedFile() file: ReceiptUpload | undefined,
    @Client() client: ClientInfo,
  ): Promise<ParticipantResponse> {
    return this.participants.uploadReceipt(
      user,
      conferenceId,
      participantId,
      file,
      client,
    );
  }

  @Delete('participants/:participantId/receipt')
  @ApiOperation({ summary: 'Remove the attached file (chairs)' })
  @ApiOkResponse({ type: ParticipantResponse })
  removeReceipt(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
    @Client() client: ClientInfo,
  ): Promise<ParticipantResponse> {
    return this.participants.removeReceipt(
      user,
      conferenceId,
      participantId,
      client,
    );
  }

  @Get('participants/:participantId/receipt')
  @ApiProduces('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({ summary: 'Download the attached file (chairs)' })
  async downloadReceipt(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Param('participantId', ParseUUIDPipe) participantId: string,
  ): Promise<StreamableFile> {
    return fileResponse(
      await this.participants.downloadReceipt(
        user,
        conferenceId,
        participantId,
      ),
    );
  }

  @Post('registrations/import')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Check (apply: false) or save (apply: true) paper payments or participants from a sheet (chairs). All rows or none.',
  })
  @ApiOkResponse({ type: RegistrationImportResponse })
  import(
    @CurrentUser() user: AuthUser,
    @ConferenceRef() conferenceId: string,
    @Body() dto: RegistrationImportDto,
    @Client() client: ClientInfo,
  ): Promise<RegistrationImportResponse> {
    return this.imports.run(user, conferenceId, dto, client);
  }
}
