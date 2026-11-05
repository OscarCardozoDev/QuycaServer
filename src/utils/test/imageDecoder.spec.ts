import { BadRequestException } from '@nestjs/common';
import { decodeImageBase64, MAX_IMAGE_BYTES } from 'src/utils/imageDecoder';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const b64 = (b: Buffer) => b.toString('base64');

describe('decodeImageBase64 (AB#263)', () => {
  it.each([
    ['jpeg', JPEG],
    ['png', PNG],
    ['webp', WEBP],
  ])('reconoce %s por sus bytes, con o sin prefijo data:', (ext, buf) => {
    expect(decodeImageBase64(b64(buf)).extension).toBe(ext);
    expect(decodeImageBase64(`data:image/jpeg;base64,${b64(buf)}`).extension).toBe(ext);
  });

  it('ignora el MIME declarado: un PNG anunciado como jpeg se guarda como png', () => {
    expect(decodeImageBase64(`data:image/jpeg;base64,${b64(PNG)}`).extension).toBe('png');
  });

  it.each([
    ['una página HTML', Buffer.from('<script>alert(1)</script>')],
    ['un SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['un PDF con prefijo de imagen', Buffer.from('%PDF-1.4\n' + '0'.repeat(100))],
  ])('rechaza %s', (_, buf) => {
    expect(() => decodeImageBase64(`data:image/jpeg;base64,${b64(buf)}`)).toThrow(BadRequestException);
  });

  it('rechaza una imagen de más de 2 MB', () => {
    const big = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    expect(() => decodeImageBase64(b64(big))).toThrow('2 MB');
  });

  it('acepta una imagen de exactamente 2 MB', () => {
    const edge = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES - JPEG.length)]);
    expect(decodeImageBase64(b64(edge)).buffer.length).toBe(MAX_IMAGE_BYTES);
  });

  it('rechaza un base64 vacío', () => {
    expect(() => decodeImageBase64('')).toThrow(BadRequestException);
  });
});
