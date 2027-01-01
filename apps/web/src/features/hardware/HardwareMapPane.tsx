import React from 'react';
import { Cpu } from 'lucide-react';
import type { AppState } from '@ruangkit/contracts';
import { AvatarIllustration } from '../../shared/ui/Primitives.tsx';

interface HardwareMapPaneProps {
  state: AppState;
  scopedMcus: AppState['microcontrollers'];
  selectedMapEntity: string | null;
  onSelectMapEntity: (id: string) => void;
}

export const HardwareMapPane: React.FC<HardwareMapPaneProps> = ({
  state,
  scopedMcus,
  selectedMapEntity,
  onSelectMapEntity,
}) => (
  <section className="rk-card overflow-hidden">
    <div className="relative w-full aspect-[4/3] sm:aspect-[16/10] min-h-[300px] max-h-[460px] bg-canvas overflow-hidden">
      <svg
        viewBox="0 0 1000 560"
        preserveAspectRatio="none"
        className="absolute inset-0 w-full h-full pointer-events-none"
        aria-hidden="true"
      >
        <rect width="1000" height="560" className="fill-canvas" />
        <rect
          x="40"
          y="40"
          width="920"
          height="480"
          rx="28"
          strokeWidth="3"
          className="fill-surface stroke-border-strong"
        />
        <line
          x1="40"
          y1="280"
          x2="960"
          y2="280"
          strokeWidth="2"
          strokeDasharray="8 8"
          className="stroke-border"
        />
        <line
          x1="500"
          y1="40"
          x2="500"
          y2="520"
          strokeWidth="2"
          strokeDasharray="8 8"
          className="stroke-border"
        />
      </svg>

      <div className="relative z-10 w-full h-full">
        {state.rooms.map((room, idx) => {
          const left = room.mapX || 18 + (idx % 3) * 30;
          const top = room.mapY || 22 + Math.floor(idx / 3) * 32;
          return (
            <div
              key={room.id}
              style={{ left: `${left}%`, top: `${top}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
            >
              <span className="px-2.5 py-1 rounded-full bg-secondary border border-border-strong text-[10px] font-bold uppercase tracking-wider text-ink-muted">
                {room.name}
              </span>
            </div>
          );
        })}

        {state.rooms.length === 0 && scopedMcus.length === 0 && state.members.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-ink-muted">
            No rooms or hardware nodes configured yet.
          </div>
        )}

        {scopedMcus.map((mcu) => (
          <button
            key={mcu.id}
            type="button"
            onClick={() => onSelectMapEntity(mcu.id)}
            style={{ left: `${mcu.mapX}%`, top: `${mcu.mapY}%` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
          >
            <div
              className={`w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-surface shadow-md border-2 flex items-center justify-center ${
                selectedMapEntity === mcu.id ? 'border-accent' : 'border-ink'
              }`}
            >
              <Cpu className="w-4 h-4 text-ink" />
            </div>
            <span className="mt-1 bg-surface/95 px-2 py-0.5 rounded-full text-[10px] font-semibold text-ink whitespace-nowrap">
              {mcu.name}
            </span>
          </button>
        ))}

        {state.members.map((member) => (
          <button
            key={member.id}
            type="button"
            onClick={() => onSelectMapEntity(member.id)}
            style={{ left: `${member.mapX}%`, top: `${member.mapY}%` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
          >
            <div className="p-0.5 rounded-full bg-surface shadow-popover border-2 border-accent">
              <AvatarIllustration variant={member.avatarVariant} size={24} />
            </div>
            <span className="mt-1 border border-selected-border bg-selected px-2 py-0.5 rounded-full text-[9px] font-semibold text-ink whitespace-nowrap">
              {member.name.split(' ')[0]}
            </span>
          </button>
        ))}
      </div>
    </div>
  </section>
);
