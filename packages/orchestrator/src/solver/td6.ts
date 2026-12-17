import fs from "node:fs";
import path from "node:path";
import { RideType, TrackElemType, worldToTile } from "@neuro-coaster/protocol";

/**
 * TD6 / RCT2 track design parser modeled directly after OpenRCT2's
 * `SawyerCoding.cpp`, `RCT2.h`, `TD46.cpp`, and `T6Importer.cpp`.
 */

interface Td6TrackElement {
  type: number;
  hasChain: boolean;
  isInverted: boolean;
  colourScheme: number;
  brakeBoosterSpeed: number;
  seatRotation: number;
}

export interface Td6EntranceElement {
  tileX: number;
  tileY: number;
  zUnits: number;
  direction: number;
  isExit: boolean;
}

export interface ParsedTd6 {
  name: string;
  rideType: number;
  rideMode: number;
  vehicleObjectId: string;
  numberOfTrains: number;
  numberOfCarsPerTrain: number;
  minWaitingTime: number;
  maxWaitingTime: number;
  operationSetting: number;
  departFlags: number;
  liftHillSpeed: number;
  numCircuits: number;
  spaceRequiredX: number;
  spaceRequiredY: number;
  lengthMetres?: number;
  excitement: number;
  intensity: number;
  nausea: number;
  isMaze: boolean;
  version: "td6" | "td7";
  trackElements: Td6TrackElement[];
  entranceElements: Td6EntranceElement[];
}

const TD6_HEADER_SIZE = 0xa3;

/** Ride types (steel and spinning) whose rotation control shares the booster's id. */
const WILD_MOUSE_TYPES = new Set([54, 94]);

/** TD6 stores a byte. OpenRCT2 expands two legacy aliases on import. TD7 already carries the full track type. */
export function td6TrackType(raw: number, rideType: number): number {
  if (raw === 101) return TrackElemType.INVERTED_UP_90_TO_FLAT_QUARTER_LOOP;
  if (raw === 100 && WILD_MOUSE_TYPES.has(rideType)) return TrackElemType.ROTATION_CONTROL_TOGGLE;
  return raw;
}

/** Track element types that carry a brake/booster speed in TD6 flags. */
const TRACK_TYPES_WITH_SPEED = new Set<number>([TrackElemType.BRAKES, TrackElemType.BOOSTER, TrackElemType.BLOCK_BRAKES]);
/** RCT2 block brakes had one fixed speed, so only TD7 files store it (`kRCT2DefaultBlockBrakeSpeed`). */
const DEFAULT_BLOCK_BRAKE_SPEED = 2;

const STATION_TRACK_TYPES = new Set<number>([
  TrackElemType.END_STATION, TrackElemType.BEGIN_STATION, TrackElemType.MIDDLE_STATION,
]);

function decodeSawyerRle(fileBytes: Uint8Array): Uint8Array {
  if (fileBytes.length < 5) {
    throw new Error("TD6 file too small");
  }
  // Last 4 bytes are the file checksum.
  const srcLen = fileBytes.length - 4;
  const out: number[] = [];

  for (let i = 0; i < srcLen; i++) {
    const code = fileBytes[i];
    if (code & 0x80) {
      i++;
      if (i >= srcLen) {
        throw new Error("Truncated TD6 RLE run");
      }
      const count = 257 - code;
      const val = fileBytes[i];
      for (let k = 0; k < count; k++) {
        out.push(val);
      }
    } else {
      const literalCount = code + 1;
      for (let k = 0; k < literalCount; k++) {
        i++;
        if (i >= srcLen) {
          throw new Error("Truncated TD6 RLE literal");
        }
        out.push(fileBytes[i]);
      }
    }
  }

  return new Uint8Array(out);
}

function readLegacyObjectIdentifier(buf: Uint8Array, offset: number): string {
  // RCTObjectEntry: 4-byte flags, 8-byte ASCII name, 4-byte checksum.
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += String.fromCharCode(buf[offset + 4 + i]);
  }
  return raw.trim();
}

export function parseTd6(fileBytes: Uint8Array, name: string): ParsedTd6 {
  const data = decodeSawyerRle(fileBytes);
  if (data.length < TD6_HEADER_SIZE + 2) {
    throw new Error(`Decompressed TD6 "${name}" smaller than header`);
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const rideType = view.getUint8(0x00);
  const rideMode = view.getUint8(0x06);
  const versionAndColour = view.getUint8(0x07);
  const versionBits = versionAndColour >> 2;
  if (versionBits !== 2 && versionBits !== 3) {
    throw new Error(`Unsupported TD6 version bits (${versionBits}) in "${name}"`);
  }
  const version: "td6" | "td7" = versionBits === 3 ? "td7" : "td6";

  const departFlags = view.getUint8(0x4b);
  const numberOfTrains = view.getUint8(0x4c);
  const numberOfCarsPerTrain = view.getUint8(0x4d);
  const minWaitingTime = view.getUint8(0x4e);
  const maxWaitingTime = view.getUint8(0x4f);
  const operationSetting = view.getUint8(0x50);
  const excitement = view.getUint8(0x5b) * 10;
  const intensity = view.getUint8(0x5c) * 10;
  const nausea = view.getUint8(0x5d) * 10;
  const vehicleObjectId = readLegacyObjectIdentifier(data, 0x70);
  const spaceRequiredX = view.getUint8(0x80);
  const spaceRequiredY = view.getUint8(0x81);
  const liftAndCircuits = view.getUint8(0xa2);
  const liftHillSpeed = liftAndCircuits & 0x1f;
  const numCircuits = liftAndCircuits >> 5;

  const isMaze = rideType === RideType.MAZE;
  let pos = TD6_HEADER_SIZE;
  const trackElements: Td6TrackElement[] = [];
  const entranceElements: Td6EntranceElement[] = [];

  if (isMaze) {
    while (pos + 4 <= data.length) {
      const all = view.getUint32(pos, true);
      pos += 4;
      if (all === 0) break;
    }
  } else {
    if (version === "td7") {
      while (pos + 2 <= data.length) {
        const type = view.getUint16(pos, true);
        if (type === 0xffff) {
          pos += 2;
          break;
        }
        const flags = view.getUint8(pos + 2);
        pos += 3;
        trackElements.push(decodeElement(type, flags, "td7"));
      }
    } else {
      while (pos < data.length) {
        const rawType = view.getUint8(pos);
        if (rawType === 0xff) {
          pos += 1;
          break;
        }
        if (pos + 2 > data.length) break;
        const flags = view.getUint8(pos + 1);
        pos += 2;
        const type = td6TrackType(rawType, rideType);
        trackElements.push(decodeElement(type, flags, "td6"));
      }
    }

    while (pos < data.length) {
      const zByte = view.getInt8(pos);
      if ((zByte & 0xff) === 0xff) {
        pos += 1;
        break;
      }
      if (pos + 6 > data.length) break;
      const dirByte = view.getUint8(pos + 1);
      const px = view.getInt16(pos + 2, true);
      const py = view.getInt16(pos + 4, true);
      pos += 6;

      entranceElements.push({
        tileX: worldToTile(px),
        tileY: worldToTile(py),
        zUnits: zByte === -128 ? -1 : zByte,
        direction: dirByte & 0x03,
        isExit: (dirByte >> 7) !== 0,
      });
    }
  }

  return {
    name,
    rideType,
    rideMode,
    vehicleObjectId,
    numberOfTrains,
    numberOfCarsPerTrain,
    minWaitingTime,
    maxWaitingTime,
    operationSetting,
    departFlags,
    liftHillSpeed,
    numCircuits,
    spaceRequiredX,
    spaceRequiredY,
    lengthMetres: view.getUint16(0x53, true) || undefined,
    excitement,
    intensity,
    nausea,
    isMaze,
    version,
    trackElements,
    entranceElements,
  };
}

function decodeElement(
  type: number,
  flags: number,
  version: "td6" | "td7",
): Td6TrackElement {
  const speedOrRotation = flags & 0x0f;
  let brakeBoosterSpeed = DEFAULT_BLOCK_BRAKE_SPEED;
  let seatRotation = 4;

  if (TRACK_TYPES_WITH_SPEED.has(type) && (type !== TrackElemType.BLOCK_BRAKES || version === "td7")) {
    brakeBoosterSpeed = speedOrRotation << 1;
  } else if (!STATION_TRACK_TYPES.has(type)) {
    seatRotation = speedOrRotation; // Station pieces hold their station number here instead.
  }

  return {
    type,
    hasChain: (flags & 0x80) !== 0,
    isInverted: (flags & 0x40) !== 0,
    colourScheme: (flags & 0x30) >> 4,
    brakeBoosterSpeed,
    seatRotation,
  };
}

export function isTrackDesignFile(fileName: string): boolean {
  return /\.td[67]$/i.test(fileName);
}

/** The name the game lists a design by: its file name up to the first dot. */
export function trackDesignName(fileName: string): string {
  return fileName.split(".", 1)[0]!;
}

/** Reads one design; null when it is a maze, incomplete or unreadable. */
export function readTrackDesign(filePath: string): ParsedTd6 | null {
  try {
    const design = parseTd6(fs.readFileSync(filePath), trackDesignName(path.basename(filePath)));
    return !design.isMaze && design.trackElements.length > 0 && design.entranceElements.length >= 2 ? design : null;
  } catch {
    return null;
  }
}

export function scanTd6Directory(tracksDir: string): ParsedTd6[] {
  if (!fs.existsSync(tracksDir)) return [];
  return fs.readdirSync(tracksDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && isTrackDesignFile(entry.name))
    .map(entry => readTrackDesign(path.join(tracksDir, entry.name)))
    .filter(design => design !== null);
}
