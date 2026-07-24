import { Schema, model, type Document } from 'mongoose'

export type ChunkStatus = 'draft' | 'published'

export interface IChunk extends Document {
  text: string
  embedding: number[]
  namespace: string
  metadata: Record<string, unknown>
  status: ChunkStatus
  createdAt: Date
}

const ChunkSchema = new Schema<IChunk>(
  {
    text: { type: String, required: true },
    embedding: { type: [Number], required: true },
    namespace: { type: String, required: true, index: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['draft', 'published'], default: 'published', index: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
)

export const ChunkModel = model<IChunk>('Chunk', ChunkSchema)
