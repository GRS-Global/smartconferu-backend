import { Module } from '@nestjs/common';
import { AccountLinkingService } from './account-linking.service.js';
import { MasterDataModule } from '../master-data/master-data.module.js';
import { PublicProfilesController } from './public-profiles.controller.js';
import { UsersController } from './users.controller.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [MasterDataModule],
  controllers: [UsersController, PublicProfilesController],
  providers: [UsersService, UsersRepository, AccountLinkingService],
  exports: [AccountLinkingService],
})
export class UsersModule {}
