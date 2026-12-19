import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
export class UploadDto {
  @IsString() @MinLength(1) @MaxLength(200) title: string;
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2000)
  source_url: string;
  @IsString() @MinLength(1) @MaxLength(150) department: string;
  @IsIn(['en', 'ne', 'mixed']) language: string = 'en';
}
export class QuestionDto {
  @IsString() @MinLength(1) @MaxLength(1000) question: string;
  @IsOptional() @IsIn(['en', 'ne']) language: string = 'en';
  @IsOptional() @IsInt() @Min(1) @Max(8) limit: number = 4;
}
export class FeedbackDto {
  @IsIn(['helpful', 'unhelpful']) value: string;
}
