import { agendaTool } from './agenda.tool'
import { winTool } from './win.tool'
import type { ToolContract } from '@shared/types'

const registry: Record<string, ToolContract> = {
  agenda: agendaTool,
  win: winTool,
}

export function getTools(names: string[]): ToolContract[] {
  return names.flatMap((name) => {
    const tool = registry[name]
    return tool ? [tool] : []
  })
}
