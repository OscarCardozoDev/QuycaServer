import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { LEGAL_VERSIONS } from 'src/common/legal';
import { CreateInstitutionDto } from 'src/modules/institutions/Institution.dto';
import { RegisterDto } from '../Auth.dto';
import { AuthService } from '../Auth.service';

describe('aceptación de los documentos legales', () => {
  const invalid = (dto: new () => object, body: object) =>
    validateSync(plainToInstance(dto, body))
      .map((e) => e.property)
      .filter((p) => p.startsWith('accepts'));

  it.each([
    ['RegisterDto', RegisterDto],
    ['CreateInstitutionDto', CreateInstitutionDto],
  ])('%s exige las dos, en true', (_, dto) => {
    expect(invalid(dto, {})).toEqual(['acceptsTerms', 'acceptsPrivacy']);
    expect(invalid(dto, { acceptsTerms: true, acceptsPrivacy: false })).toEqual(['acceptsPrivacy']);
    expect(invalid(dto, { acceptsTerms: 'true', acceptsPrivacy: true })).toEqual(['acceptsTerms']);
    expect(invalid(dto, { acceptsTerms: true, acceptsPrivacy: true })).toEqual([]);
  });

  const build = (createMany: jest.Mock) => {
    const tx = { credentials: { create: jest.fn().mockResolvedValue({ uid: 'c1' }) }, legalAcceptance: { createMany } };
    const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
    return { tx, service: new AuthService(prisma as any, {} as any) };
  };
  const dto = { mail: 'a@b.com', password: 'hash', acceptsTerms: true, acceptsPrivacy: true };

  it('el registro guarda una fila por documento con la versión del servidor', async () => {
    const { tx, service } = build(jest.fn());
    await expect(service.setCredentialData(dto)).resolves.toEqual({ uid: 'c1' });
    expect(tx.credentials.create).toHaveBeenCalledWith({ data: { mail: 'a@b.com', password: 'hash' }, select: { uid: true } });
    expect(tx.legalAcceptance.createMany).toHaveBeenCalledWith({
      data: [
        { credentialUid: 'c1', document: 'TERMS', version: LEGAL_VERSIONS.TERMS },
        { credentialUid: 'c1', document: 'PRIVACY', version: LEGAL_VERSIONS.PRIVACY },
      ],
    });
  });

  it('si no se guarda la aceptación, falla dentro de la transacción de la cuenta', async () => {
    const { service } = build(jest.fn().mockRejectedValue(new Error('sin tabla')));
    await expect(service.setCredentialData(dto)).rejects.toThrow('sin tabla');
  });
});
