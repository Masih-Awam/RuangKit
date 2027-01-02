import {
  BriefcaseBusiness,
  Clapperboard,
  Gauge,
  Lightbulb,
  Moon,
  Power,
  Shield,
  Sun,
  Thermometer,
  Wind,
} from 'lucide-react';
import type { DashboardWidget, Device, Scene, VirtualPin } from '@ruangkit/contracts';

export function getDeviceIcon(device: Device) {
  switch (device.category) {
    case 'meters':
      return Gauge;
    case 'sensors':
      return Wind;
    case 'lighting':
      return Lightbulb;
    case 'climate':
      return Thermometer;
    default:
      return Power;
  }
}

export function getDeviceSummary(device: Device): string {
  const m = device.metrics ?? {};
  if (device.category === 'meters') {
    const v = m.volt !== undefined ? `${m.volt}V` : '';
    const w = m.watt !== undefined ? `${m.watt}W` : '';
    const k = m.kwh !== undefined ? `${m.kwh}kWh` : '';
    return [v, w, k].filter(Boolean).join(' · ') || 'Live';
  }
  if (device.category === 'sensors') {
    const t = m.temperature !== undefined ? `${m.temperature}°C` : '';
    const c = m.co2 !== undefined ? `${m.co2}ppm` : '';
    return [t, c].filter(Boolean).join(' · ') || 'Live';
  }
  if (device.commandKey) {
    return device.isOn ? 'ON' : 'OFF';
  }
  return device.isOn ? 'On' : 'Off';
}

export function getAccentStyle(accent: DashboardWidget['accent']) {
  switch (accent) {
    case 'amber':
      return 'bg-warning-bg text-warning';
    case 'emerald':
      return 'bg-success-bg text-success';
    case 'coral':
      return 'bg-error-bg text-error';
    // Purple/sage are widget category accent colors (paired with WidgetBuilder ACCENT_DOTS), not UI surface colors.
    case 'purple':
      return 'bg-[#EFEAFC] text-[#6D47D9] dark:bg-[#2A2042] dark:text-[#C4B5FD]'; // theme-allow: light/dark paired category badge
    default:
      return 'bg-[#E8F2EA] text-[#3E764D] dark:bg-[#1A2E21] dark:text-[#86EFAC]'; // theme-allow: light/dark paired category badge
  }
}

export function getSceneIcon(icon: Scene['icon']) {
  switch (icon) {
    case 'film':
      return Clapperboard;
    case 'briefcase':
      return BriefcaseBusiness;
    case 'shield':
      return Shield;
    case 'moon':
      return Moon;
    default:
      return Sun;
  }
}

export function getButtonPinValue(widget: DashboardWidget, pin: VirtualPin) {
  if (pin.dataType === 'boolean') return !Boolean(pin.value);
  if (pin.dataType === 'integer' || pin.dataType === 'float') {
    const min = widget.min ?? pin.min ?? 0;
    const max = widget.max ?? pin.max ?? 1;
    return Number(pin.value) === max ? min : max;
  }
  return String(pin.value).trim().toLowerCase() === 'on' ? 'off' : 'on';
}
