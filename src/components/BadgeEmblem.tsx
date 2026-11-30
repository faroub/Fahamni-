import React from 'react';
import {
  Award,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Compass,
  Crown,
  FileCheck2,
  Flame,
  Layers,
  Lock,
  Moon,
  Shield,
  Star,
  Sunrise,
  Target,
  Timer,
  Trophy,
  Zap,
} from 'lucide-react';
import type {
  AchievementIconKey,
  AchievementTier,
} from '../services/achievementsClientService';

interface BadgeEmblemProps {
  tier: AchievementTier;
  iconKey: AchievementIconKey;
  unlocked: boolean;
  size?: 'sm' | 'md' | 'lg';
}

const TIER_STYLES: Record<
  AchievementTier,
  {
    fillStart: string;
    fillEnd: string;
    stroke: string;
    innerRing: string;
    iconColor: string;
  }
> = {
  BRONZE: {
    fillStart: '#f8d7b0',
    fillEnd: '#d98c45',
    stroke: '#9a581c',
    innerRing: '#fff2e2',
    iconColor: '#3f1f04',
  },
  SILVER: {
    fillStart: '#edf2ff',
    fillEnd: '#b9c8e8',
    stroke: '#586d96',
    innerRing: '#ffffff',
    iconColor: '#132445',
  },
  GOLD: {
    fillStart: '#ffe8a3',
    fillEnd: '#eab134',
    stroke: '#946200',
    innerRing: '#fff8df',
    iconColor: '#331f00',
  },
  PLATINUM: {
    fillStart: '#b7f5e6',
    fillEnd: '#1b8a74',
    stroke: '#005142',
    innerRing: '#e8fff9',
    iconColor: '#ffffff',
  },
};

const SIZE_MAP = {
  sm: { box: 'w-11 h-11', icon: 'w-4 h-4', lock: 'w-3 h-3' },
  md: { box: 'w-14 h-14', icon: 'w-5 h-5', lock: 'w-3.5 h-3.5' },
  lg: { box: 'w-16 h-16', icon: 'w-6 h-6', lock: 'w-4 h-4' },
};

function renderBadgeIcon(iconKey: AchievementIconKey, className: string) {
  switch (iconKey) {
    case 'flame':
      return <Flame className={className} />;
    case 'trophy':
      return <Trophy className={className} />;
    case 'award':
      return <Award className={className} />;
    case 'zap':
      return <Zap className={className} />;
    case 'star':
      return <Star className={className} />;
    case 'shield':
      return <Shield className={className} />;
    case 'crown':
      return <Crown className={className} />;
    case 'clock':
      return <Clock className={className} />;
    case 'check-circle':
      return <CheckCircle2 className={className} />;
    case 'book-open':
      return <BookOpen className={className} />;
    case 'compass':
      return <Compass className={className} />;
    case 'sunrise':
      return <Sunrise className={className} />;
    case 'moon':
      return <Moon className={className} />;
    case 'timer':
      return <Timer className={className} />;
    case 'layers':
      return <Layers className={className} />;
    case 'file-check':
      return <FileCheck2 className={className} />;
    case 'calendar':
      return <CalendarCheck className={className} />;
    case 'target':
    default:
      return <Target className={className} />;
  }
}

export const BadgeEmblem: React.FC<BadgeEmblemProps> = ({
  tier,
  iconKey,
  unlocked,
  size = 'md',
}) => {
  const palette = TIER_STYLES[tier];
  const dims = SIZE_MAP[size];
  const gradId = `badge-grad-${tier}-${iconKey}-${unlocked ? 'u' : 'l'}`;

  return (
    <div className={`relative inline-flex items-center justify-center shrink-0 ${dims.box}`}>
      <svg
        viewBox="0 0 64 64"
        aria-hidden="true"
        className="w-full h-full drop-shadow-[0_2px_6px_rgba(2,25,67,0.12)]"
      >
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={unlocked ? palette.fillStart : '#eef0ff'} />
            <stop offset="100%" stopColor={unlocked ? palette.fillEnd : '#d9e2ff'} />
          </linearGradient>
        </defs>
        {/* Outer Hexagonal Crest */}
        <polygon
          points="32,3 57,17.5 57,46.5 32,61 7,46.5 7,17.5"
          fill={`url(#${gradId})`}
          stroke={unlocked ? palette.stroke : '#a9b0c7'}
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        {/* Inner Faceted Ring */}
        <polygon
          points="32,9 51.5,20.2 51.5,43.8 32,55 12.5,43.8 12.5,20.2"
          fill="none"
          stroke={unlocked ? palette.innerRing : '#ffffff'}
          strokeOpacity={unlocked ? 0.72 : 0.65}
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>

      <div
        className="absolute inset-0 flex items-center justify-center"
        style={{ color: unlocked ? palette.iconColor : '#737685' }}
      >
        {renderBadgeIcon(iconKey, dims.icon)}
      </div>

      {!unlocked && (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -end-0.5 w-5 h-5 rounded-full bg-surface-container-lowest border border-outline-variant flex items-center justify-center text-on-surface-variant shadow-xs"
        >
          <Lock className={dims.lock} />
        </span>
      )}
    </div>
  );
};
