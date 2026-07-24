import { Types } from 'mongoose'
import { FeedbackModel, type IFeedback } from '@models/feedback.model'
import { paginationSkip, type PaginationParams } from '@core/pagination'

export async function createFeedback(data: {
  tenantSlug: string
  sessionId: string
  rating: 'up' | 'down'
  question: string
  answer: string
  ragChunks?: string[]
}): Promise<string> {
  const doc = await FeedbackModel.create(data)
  return doc._id.toString()
}

export type FeedbackListItem = Pick<
  IFeedback,
  '_id' | 'sessionId' | 'rating' | 'question' | 'answer' | 'ragChunks' | 'markedAsGap' | 'createdAt'
>

export interface FeedbackPage {
  items: FeedbackListItem[]
  total: number
}

export async function listFeedback(
  tenantSlug: string,
  filters: { onlyGaps?: boolean; rating?: 'up' | 'down' } = {},
  pagination: PaginationParams,
): Promise<FeedbackPage> {
  const query: Record<string, unknown> = { tenantSlug }
  if (filters.onlyGaps) query['markedAsGap'] = true
  if (filters.rating) query['rating'] = filters.rating

  const skip = paginationSkip(pagination)
  const [items, total] = await Promise.all([
    FeedbackModel.find(query)
      .select('sessionId rating question answer ragChunks markedAsGap createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pagination.limit)
      .lean()
      .exec(),
    FeedbackModel.countDocuments(query),
  ])

  return { items, total }
}

export async function markFeedbackAsGap(id: string, tenantSlug: string): Promise<boolean> {
  let oid: Types.ObjectId
  try {
    oid = new Types.ObjectId(id)
  } catch {
    return false
  }
  const result = await FeedbackModel.updateOne(
    { _id: oid, tenantSlug },
    { markedAsGap: true },
  ).exec()
  return result.modifiedCount > 0
}

export async function getFeedbackById(
  id: string,
  tenantSlug: string,
): Promise<Pick<IFeedback, 'question' | 'answer'> | null> {
  let oid: Types.ObjectId
  try {
    oid = new Types.ObjectId(id)
  } catch {
    return null
  }
  return FeedbackModel.findOne({ _id: oid, tenantSlug }).select('question answer').lean().exec()
}
