const NEXT_URL = 'https://www.youtube.com/youtubei/v1/next'
const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player'
let originRulesReady

// YouTube rejects the extension's Origin on InnerTube requests.
function configureOriginRules() {
    // Firefox uses a per-install UUID for the extension host, distinct from runtime.id.
    const extensionHost = new URL(chrome.runtime.getURL('')).hostname
    return chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [1, 2],
        addRules: [NEXT_URL, PLAYER_URL].map((url, index) => ({
            id: index + 1,
            action: {
                type: 'modifyHeaders',
                requestHeaders: [{ header: 'origin', operation: 'remove' }]
            },
            condition: {
                initiatorDomains: [extensionHost],
                urlFilter: `|${url}?`,
                resourceTypes: ['xmlhttprequest'],
                requestMethods: ['post']
            }
        }))
    })
}

const INNERTUBE_CLIENT_VERSION = "2.20211129.09.00"

const engagementPanelIds = [
    'engagement-panel-macro-markers-description-chapters',
    'engagement-panel-macro-markers-auto-chapters'
]

function watchSections(response) {
    return arrayOrEmpty(response?.contents?.twoColumnWatchNextResults?.results?.results?.contents)
}

function arrayOrEmpty(value) {
    return Array.isArray(value) ? value : []
}

export function chaptersFromVideoResponse(response) {
    for (const panel of arrayOrEmpty(response?.engagementPanels)) {
        const renderer = panel?.engagementPanelSectionListRenderer
        if (!engagementPanelIds.includes(renderer?.panelIdentifier)) {
            continue
        }
        const items = renderer.content?.macroMarkersListRenderer?.contents
        const chapters = arrayOrEmpty(items)
            .map(item => macroMarkersListItemRendererToChapter(item?.macroMarkersListItemRenderer))
            .filter(Boolean)
        if (chapters.length && hasIncreasingTimestamps(chapters)) {
            return chapters
        }
    }
    return []
}

function macroMarkersListItemRendererToChapter(renderer) {
    const title = renderer?.title?.simpleText
    const timestamp = renderer?.timeDescription?.simpleText
    if (typeof title !== 'string' || !title.trim() || typeof timestamp !== 'string') {
        return null
    }
    const time = parseTimestamp(timestamp)
    return Number.isFinite(time) ? { title, timestamp, time } : null
}

export function descriptionFromVideoResponse(response) {
    const section = watchSections(response).find(item => item?.videoSecondaryInfoRenderer)
    const description = section?.videoSecondaryInfoRenderer.attributedDescription?.content
    return typeof description === 'string' ? description : ''
}

export function fetchVideo(videoId) {
    return fetchYouTube(NEXT_URL, { videoId })
}

export async function fetchDuration(videoId) {
    try {
        const response = await fetchYouTube(PLAYER_URL, { videoId })
        const duration = Number(response?.videoDetails?.lengthSeconds)
        return duration > 0 ? duration : Infinity
    } catch (error) {
        console.warn('Failed to fetch video duration', error)
        return Infinity
    }
}

export function parseTimestamp(ts) {
    const match = ts.match(/^(?:(\d+):)?([0-5]?\d):([0-5]\d)$/)
    if (!match) {
        return null
    }
    const [, hours = '0', minutes, seconds] = match
    const time = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
    return Number.isSafeInteger(time) ? time : null
}

export function hasIncreasingTimestamps(chapters) {
    return chapters.every((chapter, i) => i === 0 || chapter.time > chapters[i - 1].time)
}

const INNERTUBE_API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"
const INNERTUBE_CLIENT_NAME = "WEB"

export async function fetchPinnedCommentText(videoResponse) {
    const token = commentsContinuationToken(videoResponse)
    if (!token) {
        return ''
    }
    const commentsResponse = await fetchYouTube(NEXT_URL, { continuation: token })

    const items = arrayOrEmpty(commentsResponse?.onResponseReceivedEndpoints).flatMap(
        endpoint => arrayOrEmpty(endpoint?.reloadContinuationItemsCommand?.continuationItems)
    )
    for (const item of items) {
        const thread = item?.commentThreadRenderer
        const model = thread?.commentViewModel?.commentViewModel
        const legacy = thread?.comment?.commentRenderer
        const isPinned = Boolean(model?.pinnedText || legacy?.pinnedCommentBadge)
        if (isPinned) {
            const text = commentTextByKey(commentsResponse, model?.commentKey)
                ?? legacyCommentText(legacy)
            if (text) {
                return text
            }
        }
    }
    return ''
}

function legacyCommentText(legacy) {
    return arrayOrEmpty(legacy?.contentText?.runs).map(run => run?.text).join('')
}

function commentTextByKey(response, key) {
    if (!key) {
        return
    }
    const mutations = arrayOrEmpty(response?.frameworkUpdates?.entityBatchUpdate?.mutations)
    const textOf = mutation => mutation?.payload?.commentEntityPayload?.properties?.content?.content
    const latest = mutations.findLast(mutation => mutation?.entityKey === key && typeof textOf(mutation) === 'string')
    return textOf(latest)
}

function commentsContinuationToken(response) {
    const section = watchSections(response).find(e => e?.itemSectionRenderer?.sectionIdentifier === 'comment-item-section')
    for (const item of arrayOrEmpty(section?.itemSectionRenderer.contents)) {
        const token = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token
        if (token) {
            return token
        }
    }
}

async function fetchYouTube(url, params) {
    // Share setup across concurrent requests, but allow a later retry if registration fails.
    try {
        originRulesReady ??= configureOriginRules()
        await originRulesReady
    } catch (error) {
        originRulesReady = undefined
        throw error
    }

    const body = {
        context: {
            client: {
                clientName: INNERTUBE_CLIENT_NAME,
                clientVersion: INNERTUBE_CLIENT_VERSION
            }
        },
        ...params
    }
    const response = await fetch(`${url}?key=${INNERTUBE_API_KEY}`, {
        method: "POST",
        credentials: "omit",
        redirect: "manual",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
    })

    if (response.type === 'opaqueredirect') {
        return null
    }
    if (!response.ok) {
        throw new Error(`YouTube request failed with status ${response.status}`)
    }
    return response.json()
}

