import React from 'react';
import {
  Camera,
  Cloud,
  Cpu,
  HardDrive,
  Laptop,
  Monitor,
  Network,
  Printer,
  Router,
  Server,
  Shield,
  Smartphone,
  Terminal,
  Tv,
  Wifi,
  Box,
} from 'lucide-react';
import type { DeviceClass } from '@shared/types';

export const DeviceIcon: React.FC<{ deviceClass: DeviceClass; className?: string }> = ({
  deviceClass,
  className = 'w-4 h-4',
}) => {
  switch (deviceClass) {
    case 'router':
      return <Router className={className} />;
    case 'switch':
      return <Network className={className} />;
    case 'server':
      return <Server className={className} />;
    case 'windows':
      return <Monitor className={className} />;
    case 'apple':
      return <Laptop className={className} />;
    case 'linux':
      return <Terminal className={className} />;
    case 'mobile':
      return <Smartphone className={className} />;
    case 'iot':
      return <Cpu className={className} />;
    case 'printer':
      return <Printer className={className} />;
    case 'camera':
      return <Camera className={className} />;
    case 'media':
      return <Tv className={className} />;
    case 'nas':
      return <HardDrive className={className} />;
    case 'vm':
      return <Box className={className} />;
    case 'vpn':
      return <Shield className={className} />;
    case 'cloud':
      return <Cloud className={className} />;
    default:
      return <Wifi className={className} />;
  }
};
