import { looksLikeMedia, buildFileName } from '../mediaSignature';

function withAscii(offset: number, ascii: string, size = 64): Buffer {
  const b = Buffer.alloc(size, 0);
  b.write(ascii, offset, 'ascii');
  return b;
}

describe('looksLikeMedia — audio', () => {
  it.each([
    ['ID3 (mp3)', withAscii(0, 'ID3')],
    ['RIFF/WAVE', (() => {
      const b = Buffer.alloc(64, 0);
      b.write('RIFF', 0, 'ascii');
      b.write('WAVE', 8, 'ascii');
      return b;
    })()],
    ['OggS', withAscii(0, 'OggS')],
    ['ftyp (m4a)', withAscii(4, 'ftyp')],
  ])('acepta %s', (_caso, buf) => {
    expect(looksLikeMedia(buf, 'audio')).toBe(true);
  });

  it('rechaza texto plano', () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    expect(looksLikeMedia(html, 'audio')).toBe(false);
  });

  it('rechaza un buffer mas corto que la firma minima', () => {
    expect(looksLikeMedia(Buffer.alloc(4), 'audio')).toBe(false);
  });
});

describe('looksLikeMedia — video', () => {
  it('acepta ftyp (mp4/mov)', () => {
    expect(looksLikeMedia(withAscii(4, 'ftyp'), 'video')).toBe(true);
  });

  it('acepta la cabecera EBML de webm', () => {
    const b = Buffer.alloc(64, 0);
    b[0] = 0x1a;
    b[1] = 0x45;
    b[2] = 0xdf;
    b[3] = 0xa3;
    expect(looksLikeMedia(b, 'video')).toBe(true);
  });

  // El bug que este spec evita: un .mp4 subido cuyo contenido real es texto
  // plano tiene que rechazarse, aunque el cliente haya mandado
  // Content-Type: video/mp4.
  it('rechaza texto plano disfrazado de mp4', () => {
    const fake = Buffer.from(
      '<html><body>esto no es un video</body></html>',
    );
    expect(looksLikeMedia(fake, 'video')).toBe(false);
  });

  it('un audio (RIFF/WAVE) no cuela como video', () => {
    const b = Buffer.alloc(64, 0);
    b.write('RIFF', 0, 'ascii');
    b.write('WAVE', 8, 'ascii');
    expect(looksLikeMedia(b, 'video')).toBe(false);
  });
});

describe('buildFileName', () => {
  it('es <uuid>.<ext> y descarta cualquier nombre del cliente', () => {
    expect(buildFileName('mp4')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/,
    );
  });

  it('dos llamadas no colisionan', () => {
    expect(buildFileName('mp4')).not.toBe(buildFileName('mp4'));
  });
});
