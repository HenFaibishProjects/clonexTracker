import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { BenzosEntry } from './benzos.entity';
import { BenzosController } from './benzos.controller';
import { BenzosService } from './benzos.service';
import {User} from "./auth/user.entity";
import {AuthModule} from "./auth/auth.module";
import {ContactController} from "./contactMe/contact.controller";
import {ContactService} from "./contactMe/contact.service";
import {MailService} from "./auth/mail.service";
import {AccessToken} from "./access-token.entity";
import {TokenController} from "./token.controller";
import {LearningProgressController} from "./progress/progress.controller";
import {LearningProgress} from "./progress/learning-progress.entity";
import {Note} from "./Note/notes.entity";
import {NotesController} from "./Note/notes.controller";
import {NotesModule} from "./Note/notes.module";
import { ScheduleModule } from '@nestjs/schedule';
import { AiStatusModule } from './ai-status/ai-status.module';
import { VectorModule } from './vector/vector.module';
import { AnalyticsModule } from './tracking/analytics.module';
import { InterviewPrepModule } from './interview-prep/interview-prep.module';
import { NewsModule } from './news/news.module';
import { McpModule } from './mcp/mcp.module';
import { NewsImportModule } from './news-import/news-import.module';
import { MarketDataModule } from './market-data/market-data.module';
import { AiDevRadarModule } from './ai-dev-radar/ai-dev-radar.module';

@Module({
    imports: [
        McpModule,
        NewsImportModule,
        MarketDataModule,
        ScheduleModule.forRoot(),
        AiStatusModule,
        AiDevRadarModule,
        AuthModule,
        TypeOrmModule.forRoot({
            type: 'postgres',
            host: process.env.DB_HOST,
            port: parseInt(process.env.DB_PORT || '5432', 10),
            username: process.env.DB_USERNAME,
            password: process.env.DB_PASSWORD,
            database: process.env.DB_NAME,
            autoLoadEntities: true,
            synchronize: true,
            ssl: {
                rejectUnauthorized: false
            },
        }),
        TypeOrmModule.forFeature([BenzosEntry, User, AccessToken, LearningProgress]),
        NotesModule,
        VectorModule,
        AnalyticsModule,
        InterviewPrepModule,
        NewsModule
    ],
    controllers: [AppController, BenzosController, ContactController, TokenController, LearningProgressController],
    providers: [AppService, BenzosService, ContactService, MailService],
})

export class AppModule {}
