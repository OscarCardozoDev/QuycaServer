import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateGroupDto } from '../Group.dto';

describe('UpdateGroupDto.acceptsExternalInvites', () => {
  const errs = (o: object) => validate(plainToInstance(UpdateGroupDto, o)).then((e) => e.map((x) => x.property));
  it('acepta booleanos y su omisión', async () => {
    expect(await errs({ acceptsExternalInvites: false })).toEqual([]);
    expect(await errs({})).toEqual([]);
  });
  it('rechaza un valor que no es booleano', async () => {
    expect(await errs({ acceptsExternalInvites: 'no' })).toContain('acceptsExternalInvites');
  });
});
