/**
 * Little-endian binary stream reader mirroring DuMalEngine's C++ Common::ReadStream.
 */
export class BinaryReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private offset = 0;

  constructor(buffer: ArrayBuffer | Uint8Array) {
    if (buffer instanceof Uint8Array) {
      this.bytes = buffer;
      this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } else {
      this.bytes = new Uint8Array(buffer);
      this.view = new DataView(buffer);
    }
  }

  get pos(): number {
    return this.offset;
  }

  get length(): number {
    return this.bytes.byteLength;
  }

  get remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  seek(position: number): void {
    if (position < 0 || position > this.bytes.byteLength) {
      throw new RangeError(`Seek position ${position} out of bounds (length ${this.bytes.byteLength})`);
    }
    this.offset = position;
  }

  skip(count: number): void {
    this.seek(this.offset + count);
  }

  readUint8(): number {
    this.ensure(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  readInt16LE(): number {
    this.ensure(2);
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readUint16LE(): number {
    this.ensure(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readUint32LE(): number {
    this.ensure(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readFloat32LE(): number {
    this.ensure(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readBytes(length: number): Uint8Array {
    this.ensure(length);
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  readFixedString(length: number, trimNull = true): string {
    const raw = this.readBytes(length);
    let end = raw.length;
    if (trimNull) {
      const zero = raw.indexOf(0);
      if (zero !== -1) end = zero;
    }
    return new TextDecoder('utf-8').decode(raw.subarray(0, end));
  }

  private ensure(byteCount: number): void {
    if (this.offset + byteCount > this.bytes.byteLength) {
      throw new RangeError(
        `Unexpected EOF at offset ${this.offset}: needed ${byteCount} bytes, only ${this.remaining} remaining`
      );
    }
  }
}
