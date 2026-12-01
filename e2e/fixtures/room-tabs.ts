import { createRoomProvider } from '../../packages/web/src/lib/room-provider'

const provider = createRoomProvider({ artifactId: 'same-room' })
const text = () => provider.doc.getText('body')

declare global {
  interface Window {
    roomTabs: {
      append(value: string): void
      remove(index: number): void
      value(): string
      state(): typeof provider.state
      client(): number
    }
  }
}

window.roomTabs = {
  append: (value) => text().insert(text().length, value),
  remove: (index) => text().delete(index, 1),
  value: () => text().toString(),
  state: () => provider.state,
  client: () => provider.doc.clientID,
}
window.addEventListener('pagehide', () => provider.destroy(), { once: true })
