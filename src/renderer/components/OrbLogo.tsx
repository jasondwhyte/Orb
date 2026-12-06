import React from 'react';
import orbLogoUrl from '../assets/orb-logo.png';

interface OrbLogoProps {
  size?: number;
  alert?: boolean;
  className?: string;
}

export const OrbLogo: React.FC<OrbLogoProps> = ({ size = 24, alert = false, className = '' }) => {
  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 select-none ${className}`}
      style={{ width: size, height: size }}
    >
      <img
        src={orbLogoUrl}
        alt="Orb"
        width={size}
        height={size}
        draggable={false}
        className="w-full h-full object-contain rounded-full"
      />
      {alert && (
        <span
          className="absolute -bottom-0.5 -right-0.5 rounded-full border"
          style={{
            width: Math.max(7, Math.round(size * 0.3)),
            height: Math.max(7, Math.round(size * 0.3)),
            backgroundColor: '#f43f5e',
            borderColor: 'var(--orb-panel)',
            boxShadow: '0 0 6px rgba(244, 63, 94, 0.85)',
          }}
        />
      )}
    </span>
  );
};
