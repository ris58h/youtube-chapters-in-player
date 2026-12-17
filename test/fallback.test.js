import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'

let onMessage
globalThis.chrome = {
    runtime: {
        id: 'test',
        getManifest: () => ({ manifest_version: 3 }),
        onMessage: { addListener: handler => { onMessage = handler } }
    },
    declarativeNetRequest: { updateSessionRules: async () => {} }
}
await import('../extension/background/background.js')

async function requestChapters() {
    const replies = []
    const request = { type: 'fetchChapters', videoId: 'test' }
    assert.equal(onMessage(request, {}, chapters => replies.push(chapters)), true)
    // All mocked requests settle in microtasks, including the error path.
    await setImmediate()
    assert.equal(replies.length, 1)
    return replies[0]
}

const playerResponse = { videoDetails: { shortDescription: '0:00 Intro\n1:30 Demo' } }
const descriptionChapters = [
    { title: 'Intro', timestamp: '0:00', time: 0 },
    { title: 'Demo', timestamp: '1:30', time: 90 }
]

function panel(...markers) {
    return { engagementPanelSectionListRenderer: {
        panelIdentifier: 'engagement-panel-macro-markers-description-chapters',
        content: { macroMarkersListRenderer: {
            contents: markers.map(macroMarkersListItemRenderer => ({ macroMarkersListItemRenderer }))
        } }
    } }
}

test('missing watch data or chapter panels still allow description chapters', async t => {
    for (const watch of [
        [null, { playerResponse }],
        { response: {}, playerResponse },
        { response: { engagementPanels: {} }, playerResponse: JSON.stringify(playerResponse) },
        { response: { engagementPanels: [panel({ title: { simpleText: 'No time' } })] }, playerResponse }
    ]) {
        const fetch = t.mock.method(globalThis, 'fetch', async () => ({ json: async () => watch }))
        assert.deepEqual(await requestChapters(), descriptionChapters)
        assert.equal(fetch.mock.callCount(), 1)
        fetch.mock.restore()
    }
})

test('a valid native marker takes priority despite incomplete panels and markers', async t => {
    const marker = { title: { simpleText: 'Native' }, timeDescription: { simpleText: '0:12' } }
    const incomplete = panel()
    delete incomplete.engagementPanelSectionListRenderer.content
    const response = { engagementPanels: [incomplete, panel({}, marker)] }
    t.mock.method(globalThis, 'fetch', async () => ({ json: async () => ({ response, playerResponse }) }))
    assert.deepEqual(await requestChapters(), [{ title: 'Native', timestamp: '0:12', time: 12 }])
})

test('missing panels and description allow pinned comments at a different endpoint index', async t => {
    const continuationItemRenderer = { continuationEndpoint: { continuationCommand: { token: 'next' } } }
    const section = { itemSectionRenderer: {
        sectionIdentifier: 'comment-item-section',
        contents: [{}, { continuationItemRenderer }]
    } }
    const response = { contents: { twoColumnWatchNextResults: { results: { results: { contents: [section] } } } } }
    const commentRenderer = { pinnedCommentBadge: {}, contentText: { runs: [{ text: '0:15 One\n0:45 Two' }] } }
    const continuationItems = [null, { commentThreadRenderer: { comment: { commentRenderer } } }]
    const next = { onResponseReceivedEndpoints: [{ reloadContinuationItemsCommand: { continuationItems } }] }
    t.mock.method(globalThis, 'fetch', async (_, options) => ({
        json: async () => options.method === 'POST' ? next : { response }
    }))
    assert.deepEqual(await requestChapters(), [
        { title: 'One', timestamp: '0:15', time: 15 },
        { title: 'Two', timestamp: '0:45', time: 45 }
    ])
})

test('an empty response completes the request without a comment lookup', async t => {
    const log = t.mock.method(console, 'error', () => {})
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({ json: async () => ({}) }))
    assert.deepEqual(await requestChapters(), [])
    assert.equal(fetch.mock.callCount(), 1)
    assert.equal(log.mock.callCount(), 0)
})

test('a failed request logs the error and replies once with no chapters', async t => {
    const error = new Error('Network unavailable')
    t.mock.method(globalThis, 'fetch', async () => { throw error })
    const log = t.mock.method(console, 'error', () => {})
    assert.deepEqual(await requestChapters(), [])
    assert.deepEqual(log.mock.calls[0].arguments, [error])
})
