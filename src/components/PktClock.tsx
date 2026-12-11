import React, { useEffect, useState } from 'react';
import { formatPktDate, formatPktTime } from '../utils/pktTime';

interface PktClockProps {
  showSuffix?: boolean;
  className?: string;
}

export const PktClock: React.FC<PktClockProps> = ({ showSuffix = false, className = '' }) => {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <span className={`font-mono tabular-nums ${className}`}>
      <span>{formatPktDate(now)}</span>
      <span aria-hidden="true" className="mx-1.5">
        ·
      </span>
      <span>
        {formatPktTime(now)}
        {showSuffix ? ' PKT' : ''}
      </span>
    </span>
  );
};
