import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'

let onMessage
globalThis.chrome = {
    runtime: {
        getURL: path => 'chrome-extension://test/' + path,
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

const description = '0:00 Intro\n1:30 Demo'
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

function mockChapterSources(t, description, pinnedText, lengthSeconds, engagementPanels) {
    const contents = [null, { videoSecondaryInfoRenderer: { attributedDescription: { content: description } } }]
    if (pinnedText !== undefined) {
        const continuationItemRenderer = { continuationEndpoint: { continuationCommand: { token: 'next' } } }
        contents.push({ itemSectionRenderer: {
            sectionIdentifier: 'comment-item-section',
            contents: [{}, { continuationItemRenderer }]
        } })
    }
    const video = { engagementPanels, contents: { twoColumnWatchNextResults: { results: { results: { contents } } } } }
    const commentRenderer = { pinnedCommentBadge: {}, contentText: { runs: [{ text: pinnedText }] } }
    const continuationItems = [null, { commentThreadRenderer: { comment: { commentRenderer } } }]
    const comments = { onResponseReceivedEndpoints: [{ reloadContinuationItemsCommand: { continuationItems } }] }
    return t.mock.method(globalThis, 'fetch', async (url, options) => {
        const { videoId, continuation } = JSON.parse(options.body)
        if (new URL(url).pathname === '/youtubei/v1/player') {
            return { ok: true, json: async () => ({ videoDetails: { lengthSeconds } }) }
        }
        return { ok: true, json: async () => videoId === 'test' ? video : continuation === 'next' ? comments : null }
    })
}

test('missing or incomplete chapter panels still allow description chapters', async t => {
    for (const panels of [undefined, {}, [panel({ title: { simpleText: 'No time' } })]]) {
        const fetch = mockChapterSources(t, description, undefined, '91', panels)
        assert.deepEqual(await requestChapters(), descriptionChapters)
        assert.equal(fetch.mock.callCount(), 2)
        fetch.mock.restore()
    }
})

test('native chapters only need the anonymous next request, even with incomplete markers', async t => {
    const marker = { title: { simpleText: 'Native' }, timeDescription: { simpleText: '0:12' } }
    const incomplete = panel()
    delete incomplete.engagementPanelSectionListRenderer.content
    const fetch = mockChapterSources(t, description, pinnedText, '10', [incomplete, panel({}, marker)])
    assert.deepEqual(await requestChapters(), [{ title: 'Native', timestamp: '0:12', time: 12 }])
    assert.equal(fetch.mock.callCount(), 1)
    const [url, options] = fetch.mock.calls[0].arguments
    assert.equal(url.split('?')[0], 'https://www.youtube.com/youtubei/v1/next')
    assert.equal(options.method, 'POST')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    assert.equal(JSON.parse(options.body).videoId, 'test')
})

test('automatic chapters work without video details', async t => {
    const auto = panel({ title: { simpleText: 'Auto' }, timeDescription: { simpleText: '0:00' } })
    auto.engagementPanelSectionListRenderer.panelIdentifier = 'engagement-panel-macro-markers-auto-chapters'
    t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ engagementPanels: [auto] }) }))
    assert.deepEqual(await requestChapters(), [{ title: 'Auto', timestamp: '0:00', time: 0 }])
})

const pinnedText = '0:15 One\n0:45 Two'
const pinnedChapters = [
    { title: 'One', timestamp: '0:15', time: 15 },
    { title: 'Two', timestamp: '0:45', time: 45 }
]

test('missing panels and description allow pinned comments at a different endpoint index', async t => {
    mockChapterSources(t, undefined, pinnedText)
    assert.deepEqual(await requestChapters(), pinnedChapters)
})

test('TV listings beyond the video duration do not create chapters', async t => {
    mockChapterSources(t, '06:00 Morning show\n10:00 Game show', '', '154')
    assert.deepEqual(await requestChapters(), [])
})

test('a zero duration leaves timestamps unrestricted', async t => {
    mockChapterSources(t, '', pinnedText, '0')
    assert.deepEqual(await requestChapters(), pinnedChapters)
})

test('out-of-range timestamps are skipped before choosing description or pinned chapters', async t => {
    const fetch = mockChapterSources(t, '0:00 Intro\n12:00 Typo', pinnedText + '\n1:00 End', '60')
    assert.deepEqual(await requestChapters(), pinnedChapters)
    assert.deepEqual(fetch.mock.calls.map(({ arguments: [url, options] }) => {
        const { context, ...params } = JSON.parse(options.body)
        return [new URL(url).pathname, params]
    }), [
        ['/youtubei/v1/next', { videoId: 'test' }],
        ['/youtubei/v1/player', { videoId: 'test' }],
        ['/youtubei/v1/next', { continuation: 'next' }]
    ])
})

test('valid chapters survive an out-of-range line before them', async t => {
    const fetch = mockChapterSources(t, '12:00 Typo\n0:00 Intro\n1:30 Demo', pinnedText, '91')
    assert.deepEqual(await requestChapters(), descriptionChapters)
    assert.equal(fetch.mock.callCount(), 2)
})

for (const [reason, text] of [
    ['invalid seconds', '0:00 Intro\n1:75 Demo'],
    ['invalid minutes', '0:00 Intro\n1:60:00 Demo'],
    ['duplicate starts', '0:00 Intro\n00:00 Demo'],
    ['decreasing starts', '0:00 Intro\n1:00 Demo\n0:15 Highlight']
]) {
    test(`description with ${reason} falls back to pinned chapters`, async t => {
        mockChapterSources(t, text, pinnedText)
        assert.deepEqual(await requestChapters(), pinnedChapters)
    })

    test(`pinned comment with ${reason} yields no chapters`, async t => {
        mockChapterSources(t, '', text)
        assert.deepEqual(await requestChapters(), [])
    })
}

test('invalid lines are skipped when enough valid description chapters remain', async t => {
    const fetch = mockChapterSources(t, '0:50 Intro\n1:75 Typo\n1:03:08 Demo', pinnedText)
    assert.deepEqual(await requestChapters(), [
        { title: 'Intro', timestamp: '0:50', time: 50 },
        { title: 'Demo', timestamp: '1:03:08', time: 3788 }
    ])
    assert.equal(fetch.mock.callCount(), 2)
})

test('malformed or unordered native panels allow description fallback', async t => {
    const marker = simpleText => ({ title: { simpleText: 'Native' }, timeDescription: { simpleText } })
    mockChapterSources(t, description, undefined, '91', [
        panel(marker('-1:00'), marker('0:20junk')),
        panel(marker('0:45'), marker('0:15')),
        panel(marker('0:30'), marker('0:30'))
    ])
    assert.deepEqual(await requestChapters(), descriptionChapters)
})

test('an empty response completes the request without a comment lookup', async t => {
    const log = t.mock.method(console, 'error', () => {})
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({}) }))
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

test('a redirect returns no chapters without reading the challenge page', async t => {
    const log = t.mock.method(console, 'error', () => {})
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({ type: 'opaqueredirect', ok: false, json: assert.fail }))
    assert.deepEqual(await requestChapters(), [])
    assert.equal(fetch.mock.callCount(), 1)
    assert.equal(log.mock.callCount(), 0)
})

test('no duration request is needed when neither source has enough timestamps', async t => {
    const fetch = mockChapterSources(t, '0:00 Intro', 'No chapters')
    assert.deepEqual(await requestChapters(), [])
    assert.equal(fetch.mock.callCount(), 2)
})

test('duration lookup failures preserve otherwise valid text chapters', async t => {
    const fetch = mockChapterSources(t, description)
    fetch.mock.mockImplementationOnce(async () => ({ ok: false, status: 503 }), 1)
    const warn = t.mock.method(console, 'warn', () => {})
    assert.deepEqual(await requestChapters(), descriptionChapters)
    assert.equal(warn.mock.callCount(), 1)
})
