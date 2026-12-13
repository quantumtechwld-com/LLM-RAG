import { SquarePen, Activity, CreditCard, CalendarClock } from 'lucide-react'

interface ChatSidebarProps {
  onNewChat: () => void
  onQuickAction: (message: string) => void
}

export function ChatSidebar({ onNewChat, onQuickAction }: Readonly<ChatSidebarProps>): JSX.Element {
  return (
    <aside className="flex w-13 shrink-0 flex-col items-center gap-1 border-r border-gray-100 bg-white py-2.5">
      <SidebarIcon icon={<SquarePen className="h-4.5 w-4.5" />} label="Nova conversa" onClick={onNewChat} />
      <div className="my-1 h-px w-5 bg-gray-100" />
      <SidebarIcon
        icon={<Activity className="h-4.5 w-4.5" />}
        label="Especialidades"
        onClick={() => onQuickAction('Que especialidades têm disponíveis?')}
      />
      <SidebarIcon
        icon={<CreditCard className="h-4.5 w-4.5" />}
        label="Preços"
        onClick={() => onQuickAction('Quais os preços das consultas?')}
      />
      <SidebarIcon
        icon={<CalendarClock className="h-4.5 w-4.5" />}
        label="Horários"
        onClick={() => onQuickAction('Quais os horários de funcionamento?')}
      />
    </aside>
  )
}

function SidebarIcon({
  icon,
  label,
  onClick,
}: Readonly<{ icon: React.ReactNode; label: string; onClick: () => void }>): JSX.Element {
  return (
    <div className="group relative">
      <button
        onClick={onClick}
        title={label}
        aria-label={label}
        className="flex h-9 w-9 items-center justify-center rounded-lg text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
      >
        {icon}
      </button>
      {/* Tooltip — só visível com CSS hover, não requer JS */}
      <div className="pointer-events-none absolute left-11 top-1/2 z-20 -translate-y-1/2 whitespace-nowrap rounded-md bg-gray-900 px-2 py-1 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100">
        {label}
      </div>
    </div>
  )
}
