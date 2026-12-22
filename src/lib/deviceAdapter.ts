import type { BandwidthClass, ClientAdaptationPolicy, ClientClass, ClientTelemetryInput } from './contracts';

const CLI_UA_RE = /\b(curl|wget|python-httpx|python-requests|go-http-client|insomnia|postman|httpie)\b/i;
const PHONE_UA_RE = /\b(iphone|ipod|android.*mobile|windows phone|blackberry|opera mini)\b/i;
const TABLET_UA_RE = /\b(ipad|android(?!.*mobile)|tablet|playbook|silk)\b/i;

export function detectClientClass(input: ClientTelemetryInput): ClientClass {
  if (input.overrideClass) {
    return input.overrideClass;
  }
  if (CLI_UA_RE.test(input.userAgent)) {
    return 'cli_api';
  }
  if (input.secChUaMobile === true || input.viewportWidthPx < 640 || PHONE_UA_RE.test(input.userAgent)) {
    return 'mobile';
  }
  if (
    (input.viewportWidthPx >= 640 && input.viewportWidthPx <= 1023) ||
    TABLET_UA_RE.test(input.userAgent)
  ) {
    return 'tablet';
  }
  return 'desktop';
}

export function detectBandwidthClass(input: ClientTelemetryInput): BandwidthClass {
  if (input.saveData || input.effectiveConnectionType === 'slow-2g' || input.effectiveConnectionType === '2g') {
    return 'constrained';
  }
  if (input.effectiveConnectionType === '3g') {
    return 'moderate';
  }
  return 'high';
}

export function computeAdaptationPolicy(input: ClientTelemetryInput): ClientAdaptationPolicy {
  const clientClass = detectClientClass(input);
  const bandwidthClass = detectBandwidthClass(input);
  const isConstrained = bandwidthClass === 'constrained';

  if (clientClass === 'mobile') {
    return {
      clientClass,
      bandwidthClass,
      layoutMode: 'single_column_touch',
      enableLiveCanvas: false,
      enableVncStream: false,
      enableControlPanelFull: false,
      autoVoiceSummary: true,
      maxSseChunkBytes: 1024,
      maxInlineArtifacts: 1,
      media: {
        imageFormat: isConstrained ? 'avif' : 'webp',
        imageMaxWidthPx: 720,
        imageQuality: isConstrained ? 55 : 70,
        videoMaxHeightPx: 480,
        videoCrf: 28,
        videoMaxBitrateKbps: isConstrained ? 500 : 800,
        audioBitrateKbps: isConstrained ? 32 : 64,
      },
    };
  }

  if (clientClass === 'tablet') {
    return {
      clientClass,
      bandwidthClass,
      layoutMode: 'tabbed_compact',
      enableLiveCanvas: true,
      enableVncStream: false,
      enableControlPanelFull: true,
      autoVoiceSummary: false,
      maxSseChunkBytes: 2048,
      maxInlineArtifacts: 2,
      media: {
        imageFormat: 'webp',
        imageMaxWidthPx: 1280,
        imageQuality: 80,
        videoMaxHeightPx: 720,
        videoCrf: 26,
        videoMaxBitrateKbps: 1500,
        audioBitrateKbps: 64,
      },
    };
  }

  if (clientClass === 'cli_api') {
    return {
      clientClass,
      bandwidthClass,
      layoutMode: 'headless_json',
      enableLiveCanvas: false,
      enableVncStream: false,
      enableControlPanelFull: false,
      autoVoiceSummary: false,
      maxSseChunkBytes: 8192,
      maxInlineArtifacts: 10,
      media: {
        imageFormat: 'png',
        imageMaxWidthPx: 1920,
        imageQuality: 95,
        videoMaxHeightPx: 720,
        videoCrf: 24,
        videoMaxBitrateKbps: 2500,
        audioBitrateKbps: 96,
      },
    };
  }

  return {
    clientClass: 'desktop',
    bandwidthClass,
    layoutMode: 'split_screen',
    enableLiveCanvas: true,
    enableVncStream: true,
    enableControlPanelFull: true,
    autoVoiceSummary: false,
    maxSseChunkBytes: 4096,
    maxInlineArtifacts: 4,
    media: {
      imageFormat: 'webp',
      imageMaxWidthPx: 1920,
      imageQuality: 85,
      videoMaxHeightPx: 720,
      videoCrf: 24,
      videoMaxBitrateKbps: 2500,
      audioBitrateKbps: 96,
    },
  };
}
