import { Schema, model, type Document } from 'mongoose'

export interface IFeedback extends Document {
  tenantSlug: string
  sessionId: string
  rating: 'up' | 'down'
  question: string
  answer: string
  ragChunks: string[]
  markedAsGap: boolean
  createdAt: Date
  updatedAt: Date
}

const FeedbackSchema = new Schema<IFeedback>(
  {
    tenantSlug: { type: String, required: true, index: true },
    sessionId: { type: String, required: true },
    rating: { type: String, enum: ['up', 'down'], required: true },
    question: { type: String, required: true },
    answer: { type: String, required: true },
    ragChunks: { type: [String], default: [] },
    markedAsGap: { type: Boolean, default: false },
  },
  { timestamps: true },
)

FeedbackSchema.index({ tenantSlug: 1, createdAt: -1 })
FeedbackSchema.index({ tenantSlug: 1, markedAsGap: 1 })

export const FeedbackModel = model<IFeedback>('Feedback', FeedbackSchema)
