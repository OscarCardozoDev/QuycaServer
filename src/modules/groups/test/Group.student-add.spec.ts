import { ForbiddenException } from '@nestjs/common';
import { GroupController } from '../Group.controller';

describe('GroupController.addStudent', () => {
  let controller: GroupController;
  let groupService: { addStudentToGroups: jest.Mock };

  beforeEach(() => {
    groupService = { addStudentToGroups: jest.fn().mockResolvedValue({ created: 1 }) };
    controller = new GroupController(groupService as any);
  });

  it('en una institución, el estudiante no se suma solo a un grupo (AB#543)', async () => {
    const body = { groupIds: ['g1'] };
    const req = { contextRole: 'student' } as any;

    await expect(controller.addStudent('u1', body, { uid: 'inst-1' } as any, req)).rejects.toThrow(ForbiddenException);
    expect(groupService.addStudentToGroups).not.toHaveBeenCalled();
  });

  it('el autodidacta se suma solo a un grupo de quyca-platform', async () => {
    const uid = 'u1';
    const body = { groupIds: ['g1'] };
    const institution = { uid: 'inst-1' } as any;
    const req = { contextRole: 'self-taught' } as any;

    await controller.addStudent(uid, body, institution, req);

    expect(groupService.addStudentToGroups).toHaveBeenCalledWith({
      userId: 'u1',
      groupIds: ['g1'],
      institutionId: 'inst-1',
    });
  });

  it('un estudiante no puede agregar a otra persona', async () => {
    const uid = 'u1';
    const body = { userId: 'u2', groupIds: ['g1'] };
    const institution = { uid: 'inst-1' } as any;
    const req = { contextRole: 'student' } as any;

    await expect(controller.addStudent(uid, body, institution, req)).rejects.toThrow(ForbiddenException);
    expect(groupService.addStudentToGroups).not.toHaveBeenCalled();
  });

  it('un director sí puede agregar a otra persona', async () => {
    const uid = 'u1';
    const body = { userId: 'u2', groupIds: ['g1'] };
    const institution = { uid: 'inst-1' } as any;
    const req = { contextRole: 'director' } as any;

    await controller.addStudent(uid, body, institution, req);

    expect(groupService.addStudentToGroups).toHaveBeenCalledWith({
      userId: 'u2',
      groupIds: ['g1'],
      institutionId: 'inst-1',
      // El servicio revisa que pueda editar cada grupo (AB#543).
      addedBy: { uid: 'u1', contextRole: 'director' },
    });
  });
});
