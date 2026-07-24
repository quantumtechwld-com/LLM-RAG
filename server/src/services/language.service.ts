/**
 * Language detection service — offline, zero API calls
 * Uses franc-min for lightweight language identification
 */
import { franc } from 'franc-min'
import type { Message } from '@shared/types'

export type DetectedLanguage = 'en' | 'pt' | 'other'

/**
 * Detects the primary language of a text string.
 * Returns 'en' for English, 'pt' for Portuguese, 'other' for anything else.
 * Falls back to 'pt' for very short strings (< 10 chars) — tenant default.
 */
export function detectLanguage(text: string): DetectedLanguage {
  const trimmed = text.trim()
  if (trimmed.length < 10) return 'pt' // too short to detect reliably → PT default

  const detected = franc(trimmed, { minLength: 5 })
  if (detected === 'eng') return 'en'
  if (detected === 'por') return 'pt'
  return 'other'
}

/**
 * Detects the dominant language of the current session using weighted voting
 * over the last N user messages. More robust than per-message detection because:
 * - Short messages ("ok", "yes") don't override established session language
 * - Typos and medical terminology don't break established language context
 * - Gradual language changes are respected (threshold of 2/3 majority)
 *
 * Algorithm:
 * 1. Take last 5 user messages (ignore system/assistant)
 * 2. Skip messages < 10 chars (too short to detect reliably)
 * 3. For each remaining message, detect language
 * 4. Apply recency weight: last msg = 3x, second = 2x, rest = 1x
 * 5. If EN weighted score > PT weighted score → return 'en'
 * 6. If tie or no data → use detectLanguage(lastUserMessage) as tiebreaker
 * 7. Final fallback: 'pt' (tenant default)
 */
export function detectSessionLanguage(messages: Message[]): DetectedLanguage {
  // Filter to user messages only, take last 5
  const userMessages = messages.filter((m) => m.role === 'user').slice(-5)

  if (userMessages.length === 0) return 'pt'

  // Filter out very short messages for voting (but keep for tiebreaker)
  const votingMessages = userMessages.filter((m) => m.content.trim().length >= 10)

  if (votingMessages.length === 0) {
    // All messages are short — use last message with lenient detection
    const last = userMessages.at(-1)
    return last ? detectLanguage(last.content) : 'pt'
  }

  // Weighted voting: most recent message gets highest weight
  let enScore = 0
  let ptScore = 0

  votingMessages.forEach((msg, idx) => {
    let weight = 1
    if (idx === votingMessages.length - 1)
      weight = 3 // last: 3x
    else if (idx === votingMessages.length - 2) weight = 2 // second to last: 2x

    const lang = detectLanguage(msg.content)
    if (lang === 'en') enScore += weight
    else if (lang === 'pt') ptScore += weight
    // 'other' contributes 0 — neutral
  })

  if (enScore > ptScore) return 'en'
  if (ptScore > enScore) return 'pt'

  // Tie: use the last message that's long enough as tiebreaker
  const lastLong = [...votingMessages].reverse().find((m) => m.content.trim().length >= 10)
  return lastLong ? detectLanguage(lastLong.content) : 'pt'
}

/**
 * Builds the language lock instruction injected AFTER the RAG context.
 * Empty string for PT (no-op for default language).
 * Non-empty for EN — overrides any PT signal in the context.
 */
export function buildLanguageLock(lang: DetectedLanguage, tenantDefaultLang = 'pt'): string {
  if (lang === 'pt' || lang === tenantDefaultLang) return ''
  if (lang === 'en') {
    return (
      '\n\n⚠️ MANDATORY LANGUAGE RULE: The user is writing in English. ' +
      'You MUST respond ENTIRELY in English. ' +
      'Translate all content from the reference material above into English before responding. ' +
      'Do not include any Portuguese words in your response.'
    )
  }
  return '' // 'other' — let model decide
}
