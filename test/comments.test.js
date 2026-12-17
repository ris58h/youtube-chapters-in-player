import assert from 'node:assert/strict'
import test from 'node:test'

globalThis.chrome = {
    runtime: { getManifest: () => ({ manifest_version: 3 }), id: 'test' },
    declarativeNetRequest: { updateSessionRules: async () => {} }
}
const { fetchPinnedCommentText } = await import('../extension/background/youtubei.js')

const section = {
    itemSectionRenderer: {
        sectionIdentifier: 'comment-item-section',
        contents: [{
            continuationItemRenderer: {
                continuationEndpoint: { continuationCommand: { token: 'comments' } }
            }
        }]
    }
}

function watchResponse(contents) {
    return { response: { contents: { twoColumnWatchNextResults: { results: { results: { contents } } } } } }
}

function mockComments(t, threads, mutations = []) {
    const continuationItems = threads.map(commentThreadRenderer => ({ commentThreadRenderer }))
    const data = {
        onResponseReceivedEndpoints: [{}, { reloadContinuationItemsCommand: { continuationItems } }],
        frameworkUpdates: { entityBatchUpdate: { mutations } }
    }
    t.mock.method(globalThis, 'fetch', async () => ({ json: async () => data }))
}

function entity(entityKey, content) {
    return { entityKey, payload: { commentEntityPayload: { properties: { content: { content } } } } }
}

test('uses the latest pinned text by key even when entity order differs', async t => {
    const timestamps = '0:50 Introduction\n1:30 First project'
    mockComments(t, [
        { commentViewModel: { commentViewModel: { commentKey: 'a' } } },
        { commentViewModel: { commentViewModel: { commentKey: 'b', pinnedText: { content: 'Pinned' } } } }
    ], [entity('b', 'Before edit'), entity('b', timestamps), entity('a', 'Other comment'), { entityKey: 'b' }])

    assert.equal(await fetchPinnedCommentText(watchResponse([section])), timestamps)
})

test('skips missing entities and still reads legacy pinned comment runs', async t => {
    mockComments(t, [
        { commentViewModel: { commentViewModel: { commentKey: 'missing', pinnedText: {} } } },
        { comment: { commentRenderer: {
            pinnedCommentBadge: {},
            contentText: { runs: [{ text: '0:00 Intro\n' }, { text: '1:00 Part two' }] }
        } } }
    ])

    assert.equal(await fetchPinnedCommentText([watchResponse([section])]), '0:00 Intro\n1:00 Part two')
})

test('skips unpinned legacy comments before a current pinned comment', async t => {
    const timestamps = '0:00 Intro\n1:00 Part two'
    mockComments(t, [
        { comment: { commentRenderer: { contentText: { runs: [{ text: 'Legacy comment' }] } } } },
        { commentViewModel: { commentViewModel: { commentKey: 'pin', pinnedText: { content: 'Pinned' } } } }
    ], [entity('pin', timestamps)])

    assert.equal(await fetchPinnedCommentText(watchResponse([section])), timestamps)
})

test('ignores timestamps when no comment is pinned', async t => {
    const timestamps = '0:00 Intro\n1:00 Part two'
    mockComments(t, [
        { commentViewModel: { commentViewModel: { commentKey: 'a' } } },
        { comment: { commentRenderer: { contentText: { runs: [{ text: timestamps }] } } } }
    ], [entity('a', timestamps)])

    assert.equal(await fetchPinnedCommentText(watchResponse([section])), '')
})

test('a missing comment section requires no request', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', assert.fail)
    assert.equal(await fetchPinnedCommentText(watchResponse([])), '')
    assert.equal(fetch.mock.callCount(), 0)
})

test('Chrome waits for one extension-only rule before concurrent comment requests', async t => {
    const youtubei = await import('../extension/background/youtubei.js?chrome')
    let ready
    const update = t.mock.method(chrome.declarativeNetRequest, 'updateSessionRules', () =>
        new Promise(resolve => { ready = resolve }))
    mockComments(t, [])

    const requests = [1, 2].map(() => youtubei.fetchPinnedCommentText(watchResponse([section])))
    assert.equal(update.mock.callCount(), 1)
    assert.equal(fetch.mock.callCount(), 0)
    const { addRules, removeRuleIds } = update.mock.calls[0].arguments[0]
    assert.equal(addRules.length, 1)
    assert.deepEqual(removeRuleIds, [addRules[0].id])
    assert.deepEqual(addRules[0].condition, {
        initiatorDomains: [chrome.runtime.id],
        urlFilter: '|https://www.youtube.com/youtubei/v1/next?',
        requestMethods: ['post'],
        resourceTypes: ['xmlhttprequest']
    })
    assert.deepEqual(addRules[0].action.requestHeaders, [{ header: 'origin', operation: 'remove' }])
    ready()
    await Promise.all(requests)
    assert.equal(fetch.mock.callCount(), 2)
})

test('a failed rule registration skips the request and allows a later retry', async t => {
    const youtubei = await import('../extension/background/youtubei.js?retry')
    const update = t.mock.method(chrome.declarativeNetRequest, 'updateSessionRules')
    update.mock.mockImplementationOnce(async () => { throw new Error('Registration failed') })
    t.mock.method(console, 'error', () => {})
    mockComments(t, [])

    assert.equal(await youtubei.fetchPinnedCommentText(watchResponse([section])), '')
    assert.equal(fetch.mock.callCount(), 0)
    await youtubei.fetchPinnedCommentText(watchResponse([section]))
    assert.equal(update.mock.callCount(), 2)
    assert.equal(fetch.mock.callCount(), 1)
})

test('Firefox preserves Origin unless this extension initiated the POST', async t => {
    const youtubei = await import('../extension/background/youtubei.js?firefox')
    const original = globalThis.chrome
    t.after(() => { globalThis.chrome = original })
    const addListener = t.mock.fn()
    const base = 'moz-extension://test-id/'
    globalThis.chrome = {
        runtime: { getManifest: () => ({ manifest_version: 2 }), getURL: path => base + path },
        webRequest: { onBeforeSendHeaders: { addListener } }
    }
    mockComments(t, [])
    await youtubei.fetchPinnedCommentText(watchResponse([section]))
    const [listener, filter] = addListener.mock.calls[0].arguments
    assert.deepEqual(filter, {
        urls: ['https://www.youtube.com/youtubei/v1/next?*'],
        types: ['xmlhttprequest']
    })
    const contentType = { name: 'Content-Type', value: 'application/json' }
    const request = {
        method: 'POST',
        originUrl: base + 'background/background.html',
        requestHeaders: [{ name: 'Origin', value: base }, contentType]
    }
    assert.deepEqual(listener(request), { requestHeaders: [contentType] })
    for (const originUrl of ['https://www.youtube.com/', 'moz-extension://other/', undefined]) {
        assert.equal(listener({ ...request, originUrl }), undefined)
    }
    assert.equal(listener({ ...request, method: 'GET' }), undefined)
})
