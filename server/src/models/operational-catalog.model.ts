import { Schema, model, type Document } from 'mongoose'
import { isValidIanaTimezone } from '@utils/iana-timezone'

export type ReturnEligibilityRole = 'none' | 'qualifying_origin' | 'eligible_return'

export interface ICatalogUnit {
  id: string
  name: string
  active: boolean
  timezone?: string
  address?: string
}

export interface ICatalogSpecialty {
  id: string
  name: string
  active: boolean
}

export interface ICatalogProfessional {
  id: string
  name: string
  specialtyId: string
  unitIds: string[]
  active: boolean
}

export interface ICatalogService {
  id: string
  name: string
  active: boolean
  durationMinutes?: number
}

export interface ICatalogOffer {
  id: string
  unitId: string
  specialtyId: string
  professionalId: string
  serviceId: string
  priceCents: number
  eligibilityRequired: boolean
  returnEligibilityRole: ReturnEligibilityRole
  active: boolean
}

export interface ICatalogInsuranceCoverage {
  insurerId: string
  insurerName: string
  coveragePercent: number
  active: boolean
}

export interface IOperationalCatalog extends Document {
  tenantSlug: string
  units: ICatalogUnit[]
  specialties: ICatalogSpecialty[]
  professionals: ICatalogProfessional[]
  services: ICatalogService[]
  offers: ICatalogOffer[]
  insuranceCoverages: ICatalogInsuranceCoverage[]
  createdAt: Date
  updatedAt: Date
}

const CatalogItemSchema = new Schema<ICatalogUnit>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    active: { type: Boolean, required: true, default: true },
    timezone: {
      type: String,
      validate: {
        validator: (value: string | undefined): boolean =>
          value === undefined || isValidIanaTimezone(value),
        message: 'Unit timezone must be a valid IANA timezone',
      },
    },
    address: { type: String, maxlength: 300 },
  },
  { _id: false },
)

const ServiceSchema = new Schema<ICatalogService>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    active: { type: Boolean, required: true, default: true },
    durationMinutes: { type: Number, min: 1, max: 1440 },
  },
  { _id: false },
)

const ProfessionalSchema = new Schema<ICatalogProfessional>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    specialtyId: { type: String, required: true },
    unitIds: { type: [String], required: true },
    active: { type: Boolean, required: true, default: true },
  },
  { _id: false },
)

const OfferSchema = new Schema<ICatalogOffer>(
  {
    id: { type: String, required: true },
    unitId: { type: String, required: true },
    specialtyId: { type: String, required: true },
    professionalId: { type: String, required: true },
    serviceId: { type: String, required: true },
    priceCents: { type: Number, required: true, min: 0 },
    eligibilityRequired: { type: Boolean, required: true, default: false },
    returnEligibilityRole: {
      type: String,
      enum: ['none', 'qualifying_origin', 'eligible_return'],
      required: true,
      default: 'none',
    },
    active: { type: Boolean, required: true, default: true },
  },
  { _id: false },
)

const InsuranceCoverageSchema = new Schema<ICatalogInsuranceCoverage>(
  {
    insurerId: { type: String, required: true },
    insurerName: { type: String, required: true },
    coveragePercent: { type: Number, required: true, min: 0, max: 100 },
    active: { type: Boolean, required: true, default: true },
  },
  { _id: false },
)

const OperationalCatalogSchema = new Schema<IOperationalCatalog>(
  {
    tenantSlug: { type: String, required: true, unique: true, index: true },
    units: { type: [CatalogItemSchema], default: [] },
    specialties: { type: [CatalogItemSchema], default: [] },
    professionals: { type: [ProfessionalSchema], default: [] },
    services: { type: [ServiceSchema], default: [] },
    offers: { type: [OfferSchema], default: [] },
    insuranceCoverages: { type: [InsuranceCoverageSchema], default: [] },
  },
  { timestamps: true },
)

export const OperationalCatalogModel = model<IOperationalCatalog>(
  'OperationalCatalog',
  OperationalCatalogSchema,
)
