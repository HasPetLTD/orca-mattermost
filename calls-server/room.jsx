import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LiveKitRoom, VideoConference } from '@livekit/components-react'
import '@livekit/components-styles'

function Call() {
  const [session, setSession] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function join(event) {
    event.preventDefault()
    const name = new FormData(event.currentTarget).get('name')
    setBusy(true)
    setMessage('')
    try {
      const res = await fetch('/api/join', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, invite: location.pathname.slice(3) }),
      })
      if (res.ok) setSession(await res.json())
      else setMessage(res.status === 410 ? 'This invite expired.' : 'Could not join. Check your name and try again.')
    } catch {
      setMessage('Connection failed. Try again.')
    } finally {
      setBusy(false)
    }
  }
  if (session) return <LiveKitRoom {...session} audio={false} video={false}
    style={{ width: '100%', height: '100%' }}
    onDisconnected={() => { setSession(null); setMessage('Disconnected from the call.') }}
    onError={() => { setSession(null); setMessage('Could not connect to the room.') }}>
    <VideoConference />
  </LiveKitRoom>
  return <form onSubmit={join} style={{ maxWidth: 360, padding: 24, display: 'grid', gap: 14 }}>
    <h1>Join call</h1>
    <label htmlFor="name">Display name</label>
    <input id="name" name="name" required maxLength={60} style={{ font: 'inherit', padding: 12 }}
      defaultValue={new URLSearchParams(location.hash.slice(1)).get('name') || ''} />
    <span>Your microphone and camera start off. Anyone with the link can join and see your name.</span>
    <button className="lk-button" disabled={busy}>{busy ? 'Joining…' : 'Join call'}</button>
    <div role="status">{message}</div>
  </form>
}
createRoot(document.getElementById('app')).render(<Call />)
