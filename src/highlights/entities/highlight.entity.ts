import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
  Unique,
} from 'typeorm';
import { Business } from '../../business/entities/business.entity';

export enum HighlightStatus {
  PENDING = 'PENDING', // waiting for review, not shown publicly
  APPROVED = 'APPROVED', // live on the Highlights feed
  REJECTED = 'REJECTED', // reviewed and declined (video stays in the gallery)
  REPORTED = 'REPORTED', // hidden automatically after several reports, awaiting review
  REMOVED = 'REMOVED', // taken down by the host or an admin
}

// A short vertical video shown on the Highlights feed. Hosts upload it
// straight from their device (same Cloudinary flow as gallery videos),
// but it is its own record: it does not use up a gallery video slot and
// is not shown on the business profile.
@Entity('highlights')
export class Highlight {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  businessId: string;

  @ManyToOne(() => Business, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @Column({ type: 'text' })
  videoUrl: string;

  @Column({ type: 'varchar' })
  storageKey: string;

  @Column({ type: 'int', nullable: true })
  durationSeconds: number | null;

  @Column({ type: 'varchar', length: 140, nullable: true })
  caption: string | null;

  @Index()
  @Column({ type: 'enum', enum: HighlightStatus, default: HighlightStatus.PENDING })
  status: HighlightStatus;

  @Column({ type: 'varchar', nullable: true })
  rejectReason: string | null;

  @Column({ type: 'int', default: 0 })
  likeCount: number;

  @Column({ type: 'int', default: 0 })
  reportCount: number;

  @Column({ type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}

@Entity('highlight_likes')
@Unique(['highlightId', 'userId'])
export class HighlightLike {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  highlightId: string;

  @Index()
  @Column()
  userId: string;

  @CreateDateColumn()
  createdAt: Date;
}

@Entity('highlight_reports')
@Unique(['highlightId', 'userId'])
export class HighlightReport {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  highlightId: string;

  @Column()
  userId: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  reason: string | null;

  @CreateDateColumn()
  createdAt: Date;
}

// Which highlights a signed-in viewer has already watched, so the feed shows
// them something new each visit and the history follows them across devices.
@Entity('highlight_views')
@Unique(['highlightId', 'userId'])
export class HighlightView {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  highlightId: string;

  @Index()
  @Column()
  userId: string;

  @CreateDateColumn()
  createdAt: Date;
}
