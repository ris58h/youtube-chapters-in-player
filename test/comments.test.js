import assert from 'node:assert/strict'
import test from 'node:test'

globalThis.chrome = { permissions: { contains: (_, reply) => reply(false) } }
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
