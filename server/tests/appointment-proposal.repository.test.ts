import { beforeEach, describe, expect, it } from 'vitest'
import { AppointmentModel } from '../src/models/appointment.model'
import { AppointmentProposalModel } from '../src/models/appointment-proposal.model'
import {
  claimAppointmentProposal,
  createAppointmentProposal,
  findAppointmentProposal,
  markAppointmentProposalConfirmed,
  type ProposalScope,
} from '../src/repositories/appointment-proposal.repository'
import { createAppointment } from '../src/repositories/appointment.repository'
import {
  confirmProposal,
  invalidatePendingForNewUserTurn,
  isUnambiguousProposalAffirmation,
  isUnambiguousProposalRefusal,
  isProposalSelectionChange,
} from '../src/services/appointment-proposal.service'

const scope: ProposalScope = {
  tenantSlug: 'proposal-repository-test',
  sessionId: 'session-repository-test',
  actorKey: 'actor-repository-test',
  channel: 'web',
}

beforeEach(async () => {
  await Promise.all([
    AppointmentProposalModel.deleteMany({ tenantSlug: scope.tenantSlug }).exec(),
    AppointmentModel.deleteMany({ tenantSlug: scope.tenantSlug }).exec(),
  ])
  await Promise.all([AppointmentProposalModel.init(), AppointmentModel.init()])
})

async function newProposal(now = new Date()): Promise<string> {
  const proposal = await createAppointmentProposal({
    ...scope,
    paciente: 'Paciente de teste',
    unitId: 'unit-a',
    specialtyId: 'specialty-a',
    professionalId: 'professional-a',
    serviceId: 'service-a',
    data: '2027-01-11',
    hora: '09:00',
    now,
  })
  return proposal.proposalId
}

describe('appointment proposal Mongo persistence', () => {
  it('accepts only exact affirmative turns and rejects doubt, negation, qualification or changes', () => {
    for (const phrase of ['sim', 'Confirmo!', 'está correto.', 'yes']) {
      expect(isUnambiguousProposalAffirmation(phrase)).toBe(true)
    }
    for (const phrase of [
      'sim, mas',
      'sim?',
      'acho que sim',
      'não',
      'não, obrigado',
      'sim, mas prefiro outra hora',
      'pode ser, talvez',
    ]) {
      expect(isUnambiguousProposalAffirmation(phrase)).toBe(false)
    }
  })

  it('keeps informational questions and doubt pending and never treats them as confirmation', async () => {
    const proposalId = await newProposal()
    const question = 'Qual é o horário de funcionamento?'
    expect(isProposalSelectionChange(question)).toBe(false)
    expect(await invalidatePendingForNewUserTurn(scope, question)).toBe('unchanged')
    expect(await invalidatePendingForNewUserTurn(scope, 'Ainda tenho dúvidas.')).toBe('unchanged')

    let createCalls = 0
    const result = await confirmProposal({
      scope,
      proposalId,
      literalUserTurn: 'Ainda tenho dúvidas.',
      callbacks: {
        create: async () => {
          createCalls += 1
          return { id: 'unexpected', shortCode: 'unexpected', status: 'active' }
        },
      },
    })

    expect(result).toEqual({ confirmado: false, code: 'CONFIRMATION_NOT_EXPLICIT' })
    expect(createCalls).toBe(0)
    expect((await findAppointmentProposal(scope, proposalId))?.status).toBe('pending')
    expect(await AppointmentModel.countDocuments({ tenantSlug: scope.tenantSlug })).toBe(0)
  })

  it('invalidates an explicit refusal so a later "sim" cannot create the refused booking', async () => {
    const refusals = ['Não, obrigado', 'Não quero marcar']

    for (const refusal of refusals) {
      expect(isUnambiguousProposalRefusal(refusal)).toBe(true)
      const proposalId = await newProposal()
      expect(await invalidatePendingForNewUserTurn(scope, refusal)).toBe('invalidated')
      expect((await findAppointmentProposal(scope, proposalId))?.status).toBe('invalidated')

      let createCalls = 0
      const laterAffirmation = await confirmProposal({
        scope,
        proposalId,
        literalUserTurn: 'sim',
        callbacks: {
          create: async () => {
            createCalls += 1
            return { id: 'unexpected', shortCode: 'unexpected', status: 'active' }
          },
        },
      })
      expect(laterAffirmation).toEqual({ confirmado: false, code: 'PROPOSAL_NOT_FOUND' })
      expect(createCalls).toBe(0)
    }

    expect(isUnambiguousProposalRefusal('Não sei, talvez')).toBe(false)
    expect(await AppointmentModel.countDocuments({ tenantSlug: scope.tenantSlug })).toBe(0)
  })

  it('invalidates pending proposals only for explicit selection changes and blocks old booking', async () => {
    const selectionChanges = [
      'Quero mudar a unidade para outra clínica',
      'Prefiro outro serviço',
      'Quero mudar para outro profissional',
      'Quero alterar a data para 12/01/2027',
      'Pode ser às 10:30?',
    ]

    for (const userTurn of selectionChanges) {
      expect(isProposalSelectionChange(userTurn)).toBe(true)
      const proposalId = await newProposal()
      expect(await invalidatePendingForNewUserTurn(scope, userTurn)).toBe('invalidated')
      expect((await findAppointmentProposal(scope, proposalId))?.status).toBe('invalidated')

      let createCalls = 0
      const result = await confirmProposal({
        scope,
        proposalId,
        literalUserTurn: 'sim',
        callbacks: {
          create: async () => {
            createCalls += 1
            return { id: 'unexpected', shortCode: 'unexpected', status: 'active' }
          },
        },
      })
      expect(result).toEqual({ confirmado: false, code: 'PROPOSAL_NOT_FOUND' })
      expect(createCalls).toBe(0)
    }

    expect(await AppointmentModel.countDocuments({ tenantSlug: scope.tenantSlug })).toBe(0)
  })

  it('uses Mongo atomic CAS so concurrent confirmations have one winner', async () => {
    const proposalId = await newProposal()
    const claims = await Promise.all([
      claimAppointmentProposal(scope, proposalId, new Date()),
      claimAppointmentProposal(scope, proposalId, new Date()),
    ])

    expect(claims.filter(Boolean)).toHaveLength(1)
  })

  it('treats the exact ten-minute expiry boundary as expired', async () => {
    const createdAt = new Date('2027-01-01T10:00:00.000Z')
    const proposalId = await newProposal(createdAt)
    const claim = await claimAppointmentProposal(
      scope,
      proposalId,
      new Date('2027-01-01T10:10:00.000Z'),
    )

    expect(claim).toBeNull()
    const stored = await findAppointmentProposal(scope, proposalId)
    expect(stored?.expiresAt.toISOString()).toBe('2027-01-01T10:10:00.000Z')
  })

  it('recovers the appointmentId after a durable appointment write before proposal finalization', async () => {
    const proposalId = await newProposal()
    let afterConfirmedCalls = 0
    const result = await confirmProposal({
      scope,
      proposalId,
      explicitAction: true,
      callbacks: {
        create: async (proposal) => {
          const created = await createAppointment({
            tenantSlug: scope.tenantSlug,
            slotId: `proposal-slot-${proposalId}`,
            proposalId,
            proposalSessionId: scope.sessionId,
            proposalActorKey: scope.actorKey,
            proposalChannel: scope.channel,
            paciente: proposal.paciente,
            date: proposal.data,
            time: proposal.hora,
          })
          throw new Error(`simulated process interruption after ${created.id}`)
        },
        afterConfirmed: async () => {
          afterConfirmedCalls += 1
        },
      },
    })

    expect(result.confirmado).toBe(true)
    if (!result.confirmado) return
    expect(result.recovered).toBe(true)
    expect(result.consultaId).toBeTruthy()
    expect(afterConfirmedCalls).toBe(1)
    expect(await AppointmentModel.countDocuments({ tenantSlug: scope.tenantSlug, proposalId })).toBe(1)

    const retry = await confirmProposal({
      scope,
      proposalId,
      explicitAction: true,
      callbacks: {
        create: async () => {
          throw new Error('confirmed proposal must not create again')
        },
        afterConfirmed: async () => {
          afterConfirmedCalls += 1
        },
      },
    })
    expect(retry).toMatchObject({
      confirmado: true,
      consultaId: result.consultaId,
      recovered: true,
    })
    expect(afterConfirmedCalls).toBe(1)
  })

  it('resumes incomplete post-confirmation work without recreating the durable appointment', async () => {
    const proposalId = await newProposal()
    let createCalls = 0
    let effectCalls = 0
    let reminderDispatches = 0
    const first = await confirmProposal({
      scope,
      proposalId,
      explicitAction: true,
      callbacks: {
        create: async () => {
          createCalls += 1
          const created = await createAppointment({
            tenantSlug: scope.tenantSlug,
            slotId: `proposal-slot-${proposalId}`,
            proposalId,
            proposalSessionId: scope.sessionId,
            proposalActorKey: scope.actorKey,
            proposalChannel: scope.channel,
            paciente: 'Paciente de teste',
            date: '2027-01-11',
            time: '09:00',
          })
          return { ...created, status: 'active' }
        },
        afterConfirmed: async (_proposal, _appointment, claimEffect) => {
          effectCalls += 1
          if (await claimEffect('reminder')) reminderDispatches += 1
          throw new Error('simulated crash while effects are incomplete')
        },
      },
    })
    expect(first).toMatchObject({ confirmado: false, code: 'POST_CONFIRMATION_FAILED' })

    const stored = await AppointmentProposalModel.findOne({ ...scope, proposalId }).exec()
    expect(stored?.status).toBe('confirming')
    if (stored) {
      stored.claimExpiresAt = new Date(0)
      await stored.save()
    }

    const retry = await confirmProposal({
      scope,
      proposalId,
      explicitAction: true,
      callbacks: {
        create: async () => {
          createCalls += 1
          throw new Error('recovery must reuse the durable appointment')
        },
        afterConfirmed: async (_proposal, _appointment, claimEffect) => {
          effectCalls += 1
          if (await claimEffect('reminder')) reminderDispatches += 1
        },
      },
    })
    expect(retry).toMatchObject({ confirmado: true, recovered: true })
    expect(createCalls).toBe(1)
    expect(effectCalls).toBe(2)
    expect(reminderDispatches).toBe(1)
    expect((await AppointmentProposalModel.findOne({ ...scope, proposalId }))?.status).toBe('confirmed')
  })

  it('does not expose a proposal to another actor, tenant, session or channel', async () => {
    const proposalId = await newProposal()
    const scopes: ProposalScope[] = [
      { ...scope, actorKey: 'different-actor' },
      { ...scope, tenantSlug: 'different-tenant' },
      { ...scope, sessionId: 'different-session' },
      { ...scope, channel: 'whatsapp' },
    ]

    for (const otherScope of scopes) {
      expect(await findAppointmentProposal(otherScope, proposalId)).toBeNull()
    }
  })

  it('persists one Appointment per tenant/proposalId using a unique Mongo index', async () => {
    const proposalId = await newProposal()
    const appointment = {
      tenantSlug: scope.tenantSlug,
      slotId: `slot-unique-${proposalId}`,
      proposalId,
      proposalSessionId: scope.sessionId,
      proposalActorKey: scope.actorKey,
      proposalChannel: scope.channel,
      paciente: 'Paciente de teste',
      date: '2027-01-11',
      time: '09:00',
    }
    await AppointmentModel.create(appointment)
    await expect(AppointmentModel.create(appointment)).rejects.toMatchObject({ code: 11000 })
    expect(await AppointmentModel.countDocuments({ tenantSlug: scope.tenantSlug, proposalId })).toBe(1)
  })

  it('marks a confirmed result using the winner claim token', async () => {
    const proposalId = await newProposal()
    const claim = await claimAppointmentProposal(scope, proposalId, new Date())
    expect(claim?.claimToken).toBeTruthy()
    const marked = await markAppointmentProposalConfirmed(
      scope,
      proposalId,
      { id: 'mongo-appointment-id', shortCode: 'abc123', status: 'active' },
      claim?.claimToken,
    )
    expect(marked?.status).toBe('confirmed')
    expect(marked?.active).toBe(false)
  })
})
