import { ExtendedKind } from '@/constants'
import { TDmMessage } from '@/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  getDmMessageById: vi.fn(),
  getDmMessages: vi.fn(),
  getDmConversation: vi.fn(),
  saveDmMessage: vi.fn(),
  saveDmConversation: vi.fn(),
  getAllDmConversations: vi.fn()
}))

const mockClient = vi.hoisted(() => ({
  fetchDmRelays: vi.fn(),
  fetchEvents: vi.fn(),
  fetchEncryptionKeyAnnouncement: vi.fn()
}))

const mockStorage = vi.hoisted(() => ({
  getDmBackwardCursor: vi.fn(),
  setDmBackwardCursor: vi.fn()
}))

const mockNip17 = vi.hoisted(() => ({
  unwrapMessage: vi.fn()
}))

vi.mock('./indexed-db.service', () => ({ default: db }))
vi.mock('./client.service', () => ({ default: mockClient }))
vi.mock('./crypto-file.service', () => ({ default: {} }))
vi.mock('./encryption-key.service', () => ({ default: {} }))
vi.mock('./local-storage.service', () => ({ default: mockStorage }))
vi.mock('./nip17-gift-wrap.service', () => ({ default: mockNip17 }))

import dmService from './dm.service'

const participantsKey = 'alice:bob'
const imageMessage = {
  id: 'image',
  participantsKey,
  senderPubkey: 'alice',
  content: 'https://example.com/encrypted-file',
  decryptedRumor: { kind: ExtendedKind.RUMOR_FILE, tags: [['file-type', 'image/png']] }
} as TDmMessage

describe('DM reply previews', () => {
  const subscriptions = new Set<() => void>()
  const cleanups: (() => void)[] = []
  const dataChanged = () => subscriptions.forEach((listener) => listener())
  const flush = async () => {
    await Promise.resolve()
    await Promise.resolve()
  }
  const watch = (listener: (message: TDmMessage | null) => void, id = 'image') => {
    const stop = dmService.watchReplyTo(id, participantsKey, listener)
    cleanups.push(stop)
    return stop
  }

  beforeEach(() => {
    vi.resetAllMocks()
    subscriptions.clear()
    vi.spyOn(dmService, 'onDataChanged').mockImplementation((listener) => {
      subscriptions.add(listener)
      return () => {
        subscriptions.delete(listener)
      }
    })
    db.getDmMessageById.mockResolvedValue(null)
  })

  afterEach(() => {
    cleanups.splice(0).forEach((stop) => stop())
    vi.restoreAllMocks()
  })

  it('fills an unresolved quote when the image arrives after the reply', async () => {
    const listener = vi.fn()
    watch(listener)
    await flush()
    expect(listener).toHaveBeenLastCalledWith(null)

    db.getDmMessageById.mockResolvedValue(imageMessage)
    dataChanged()
    await flush()
    expect(listener).toHaveBeenLastCalledWith(imageMessage)
    expect(dmService.getFilePreviewContent(imageMessage.decryptedRumor.tags)).toBe('[Image]')
  })

  it('looks up the original message even when a stored reply has an old preview snapshot', async () => {
    const legacyReply = {
      id: 'reply',
      participantsKey,
      replyTo: { id: 'image', content: 'outdated preview', senderPubkey: 'bob' }
    }
    db.getDmMessages.mockResolvedValue([legacyReply])
    db.getDmConversation.mockResolvedValue(null)
    db.getDmMessageById.mockResolvedValue(imageMessage)
    const [reply] = await dmService.getMessages('alice', 'bob')
    const listener = vi.fn()
    watch(listener, reply.replyTo!.id)
    await flush()

    expect(db.getDmMessageById).toHaveBeenCalledWith('image')
    expect(listener).toHaveBeenLastCalledWith(imageMessage)
  })

  it('does not replace a newer result with a stale lookup', async () => {
    let finishFirst!: (message: TDmMessage | null) => void
    db.getDmMessageById.mockImplementationOnce(
      () => new Promise((resolve) => (finishFirst = resolve))
    )
    const listener = vi.fn()
    watch(listener)
    db.getDmMessageById.mockResolvedValue(imageMessage)
    dataChanged()
    await flush()
    finishFirst(null)
    await flush()

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenLastCalledWith(imageMessage)
  })

  it('stops querying and ignores pending results after unsubscribing', async () => {
    db.getDmMessageById.mockResolvedValue(imageMessage)
    const listener = vi.fn()
    const stop = watch(listener)
    stop()
    await flush()
    dataChanged()
    await flush()

    expect(listener).not.toHaveBeenCalled()
    expect(db.getDmMessageById).toHaveBeenCalledTimes(1)
  })

  it('does not preview a message from a different conversation', async () => {
    db.getDmMessageById.mockResolvedValue({ ...imageMessage, participantsKey: 'alice:charlie' })
    const listener = vi.fn()
    watch(listener)
    await flush()
    expect(listener).toHaveBeenLastCalledWith(null)
  })

  it('retries after a failed database lookup', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    db.getDmMessageById.mockRejectedValueOnce(new Error('database unavailable'))
    const listener = vi.fn()
    watch(listener)
    await flush()
    expect(listener).toHaveBeenLastCalledWith(null)

    db.getDmMessageById.mockResolvedValue(imageMessage)
    dataChanged()
    await flush()
    expect(listener).toHaveBeenLastCalledWith(imageMessage)
  })
})

describe('DM sync batching and verification', () => {
  const accountPubkey = 'a'.repeat(64)
  const peerPubkey = 'b'.repeat(64)
  const peerEncPubkey = 'c'.repeat(64)
  const myKeypair = { pubkey: 'd'.repeat(64), privkey: new Uint8Array(32) }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('emits data changed after each forward-sync batch and uses 100-event initial cold backward-sync page', async () => {
    mockClient.fetchDmRelays.mockResolvedValue(['wss://dm.example'])
    mockStorage.getDmBackwardCursor.mockReturnValue(undefined)

    const forwardBatch = [{ id: 'gw-fwd-1', created_at: 2_000 }]
    const coldFirstBatch = [{ id: 'gw-old-1', created_at: 1_500 }]
    const coldSecondBatch = [{ id: 'gw-old-2', created_at: 1_000 }]

    mockClient.fetchEvents
      .mockResolvedValueOnce(forwardBatch)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(coldFirstBatch)
      .mockResolvedValueOnce(coldSecondBatch)
      .mockResolvedValueOnce([])

    const processSpy = vi
      .spyOn(dmService as unknown as { processGiftWrapBatch: () => Promise<void> }, 'processGiftWrapBatch')
      .mockResolvedValue(undefined)
    const onChanged = vi.fn()
    const unsubscribe = dmService.onDataChanged(onChanged)

    await dmService.initMessages(accountPubkey, myKeypair, 1_900)
    unsubscribe()

    // Forward sync emits immediately after processing its batch, and each backward batch emits too.
    expect(processSpy).toHaveBeenCalledTimes(3)
    expect(onChanged).toHaveBeenCalledTimes(3)

    // Cold backward sync: first page uses limit 100 (no until), subsequent pages use limit 1000.
    expect(mockClient.fetchEvents).toHaveBeenNthCalledWith(
      3,
      ['wss://dm.example'],
      expect.objectContaining({ limit: 100 })
    )
    expect(mockClient.fetchEvents.mock.calls[2][1]).not.toHaveProperty('until')
    expect(mockClient.fetchEvents).toHaveBeenNthCalledWith(
      4,
      ['wss://dm.example'],
      expect.objectContaining({ limit: 1000, until: 1_499 })
    )
  })

  it('deduplicates and parallelizes canonical Kind 10044 verification across legacy messages in a batch', async () => {
    const giftWraps = [
      { id: 'gw-1', created_at: 100, kind: 1059, pubkey: '1'.repeat(64), tags: [], content: '', sig: '' },
      { id: 'gw-2', created_at: 101, kind: 1059, pubkey: '2'.repeat(64), tags: [], content: '', sig: '' },
      { id: 'gw-3', created_at: 102, kind: 1059, pubkey: '3'.repeat(64), tags: [], content: '', sig: '' }
    ]

    vi.spyOn(dmService as unknown as { tryUnwrap: (evt: { id: string }) => unknown }, 'tryUnwrap').mockImplementation(
      (evt) => ({
        rumor: {
          id: `rumor-${evt.id}`,
          pubkey: peerPubkey,
          created_at: 100,
          kind: 14,
          tags: [['p', accountPubkey]],
          content: `hello-${evt.id}`
        },
        senderPubkey: peerPubkey,
        senderEncryptionPubkey: peerEncPubkey,
        sealSignedByIdentity: false
      })
    )

    // First cached lookup misses, triggering a single force-refetch for peerPubkey across all 3 messages.
    const canonicalSpy = vi
      .spyOn(dmService, 'getCanonicalEncryptionPubkey')
      .mockImplementation(async (_pubkey, skipCache) => (skipCache ? peerEncPubkey : null))

    const saveSpy = vi
      .spyOn(dmService as unknown as { saveMessage: (msg: TDmMessage) => Promise<void> }, 'saveMessage')
      .mockResolvedValue(undefined)
    const rebuildSpy = vi
      .spyOn(
        dmService as unknown as {
          rebuildConversationsFromMessages: (
            accountPubkey: string,
            messages: TDmMessage[],
            encryptionPubkeyMap: Map<string, string>
          ) => Promise<void>
        },
        'rebuildConversationsFromMessages'
      )
      .mockResolvedValue(undefined)

    await (
      dmService as unknown as {
        processGiftWrapBatch: (
          accountPubkey: string,
          keypair: typeof myKeypair,
          events: typeof giftWraps
        ) => Promise<void>
      }
    ).processGiftWrapBatch(accountPubkey, myKeypair, giftWraps)

    // Only 1 cached lookup + 1 refresh lookup for all 3 legacy messages from the same peer.
    expect(canonicalSpy).toHaveBeenCalledTimes(2)
    expect(canonicalSpy).toHaveBeenNthCalledWith(1, peerPubkey)
    expect(canonicalSpy).toHaveBeenNthCalledWith(2, peerPubkey, true)

    expect(saveSpy).toHaveBeenCalledTimes(3)
    for (const call of saveSpy.mock.calls) {
      expect(call[0].verified).toBe(true)
    }
    expect(rebuildSpy).toHaveBeenCalledOnce()
    expect(rebuildSpy.mock.calls[0][2].get(peerPubkey)).toBe(peerEncPubkey)
  })
})
