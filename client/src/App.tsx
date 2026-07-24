import { BrowserRouter, Routes, Route } from 'react-router-dom'
import ChatPage from '@pages/ChatPage'
import AdminPage from '@pages/AdminPage'
import PrivacyPage from '@pages/PrivacyPage'

export default function App(): JSX.Element {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/:tenant/admin" element={<AdminPage />} />
        <Route path="/:tenant/privacy" element={<PrivacyPage />} />
        <Route path="/:tenant" element={<ChatPage />} />
        <Route
          path="/"
          element={
            <div style={{ padding: 32, fontFamily: 'system-ui, sans-serif', color: '#555' }}>
              Acesse <code>/demo</code> para testar o chat.
            </div>
          }
        />
      </Routes>
    </BrowserRouter>
  )
}
