// Use the screen, not the window. Rotating a phone or resizing a desktop
// window must not change access. iPads can identify as Macs or as Mobile.
export function isPlantPhone() {
  const ua = navigator.userAgent;
  if (/iPad|Tablet|PlayBook|Silk\//i.test(ua)) return false;
  if (navigator.userAgentData?.mobile || /iPhone|iPod|Windows Phone|Opera Mini|Android.*Mobile|BlackBerry|BB10|KaiOS/i.test(ua)) return true;
  const shortSide = Math.min(screen.width, screen.height);
  return shortSide > 0 && shortSide < 600;
}
