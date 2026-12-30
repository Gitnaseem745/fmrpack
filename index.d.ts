export type OutputFormat = 'fir' | 'fmr' | 'both';
export type FirCompression = 'wsq' | 'raw' | 'png' | 'jpeg';

export interface ConvertProgress {
    current: number;
    total: number;
    file: string;
}

export interface ConvertOptions {
    outputDir?: string;
    recursive?: boolean;
    format?: OutputFormat;
    compression?: FirCompression;
    finger?: string | number;
    dpi?: number;
    impressionType?: number;
    deviceId?: number;
    flip?: boolean;
    preview?: boolean;
    maxMinutiae?: number;
    minDistance?: number;
    cleanup?: boolean;
    onProgress?: (progress: ConvertProgress) => void;
}

export interface ConvertResult {
    status: 'success' | 'error';
    input: string;
    output?: string;
    fir?: string;
    firBytes?: number;
    fmr?: string;
    fmrBytes?: number;
    preview?: string;
    width?: number;
    height?: number;
    dpi?: number;
    quality?: number;
    fingerPosition?: number;
    fingerName?: string;
    minutiaeCount?: number | null;
    error?: string;
}

export interface FirImageRecord {
    blockLength: number;
    payloadLength: number;
    fingerPosition: number;
    fingerName: string;
    viewCount: number;
    viewNumber: number;
    quality: number;
    impressionType: number;
    impressionName: string;
    width: number;
    height: number;
}

export interface ParsedFir {
    file?: string;
    format: 'FIR';
    standard: string;
    version: string;
    totalLength: number;
    captureDeviceId: number;
    acquisitionLevel: number;
    numImages: number;
    scaleUnits: string;
    scanResolution: { x: number; y: number };
    imageResolution: { x: number; y: number };
    pixelDepth: number;
    compressionCode: number;
    compression: string;
    images: FirImageRecord[];
}

export interface FmrMinutia {
    type: number;
    typeName: string;
    x: number;
    y: number;
    angleRaw: number;
    angleDeg: number;
    quality: number;
}

export interface FmrViewRecord {
    fingerPosition: number;
    fingerName: string;
    viewNumber: number;
    impressionType: number;
    impressionName: string;
    quality: number;
    numMinutiae: number;
    extendedLength: number;
    minutiae: FmrMinutia[];
}

export interface ParsedFmr {
    file?: string;
    format: 'FMR';
    standard: string;
    version: string;
    totalLength: number;
    captureEquipment: number;
    width: number;
    height: number;
    resolutionPpcm: { x: number; y: number };
    estimatedDpi: { x: number; y: number };
    numViews: number;
    views: FmrViewRecord[];
}

export function convert(inputPath: string | string[], options?: ConvertOptions): Promise<ConvertResult[]>;
export function inspectFile(filePath: string): Promise<ParsedFir | ParsedFmr>;
export function parseFir(buffer: Buffer): ParsedFir;
export function parseFmr(buffer: Buffer): ParsedFmr;

