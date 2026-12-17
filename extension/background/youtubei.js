const NEXT_URL = 'https://www.youtube.com/youtubei/v1/next'
let originRuleReady

// YouTube rejects the extension's Origin on comment requests. The page uses the same endpoint.
async function configureOriginRule() {
    if (chrome.runtime.getManifest().manifest_version === 3) {
        // Chrome/Chromium (Manifest V3) uses a session rule scoped to this extension's runtime ID.
        return chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: [1],
            addRules: [{
                id: 1,
                action: {
                    type: 'modifyHeaders',
                    requestHeaders: [{ header: 'origin', operation: 'remove' }]
                },
                condition: {
                    initiatorDomains: [chrome.runtime.id],
                    urlFilter: `|${NEXT_URL}?`,
                    resourceTypes: ['xmlhttprequest'],
                    requestMethods: ['post']
                }
            }]
        })
    }

    // In Firefox (Manifest V2), remove Origin manually for requests from this extension.
    const extensionURL = chrome.runtime.getURL('')
    chrome.webRequest.onBeforeSendHeaders.addListener(
        details => {
            if (details.method !== 'POST' || !details.originUrl?.startsWith(extensionURL)) {
                return
            }
            return {
                requestHeaders: details.requestHeaders.filter(header => header.name.toLowerCase() !== 'origin')
            }
        },
        { urls: [`${NEXT_URL}?*`], types: ['xmlhttprequest'] },
        ['blocking', 'requestHeaders']
    )
}

const INNERTUBE_CLIENT_VERSION = "2.20211129.09.00"

const engagementPanelIds = [
    'engagement-panel-macro-markers-description-chapters',
    'engagement-panel-macro-markers-auto-chapters'
]

function arrayOrEmpty(value) {
    return Array.isArray(value) ? value : []
}

export function chaptersFromVideoResponse(videoResponse) {
    const response = Array.isArray(videoResponse)
        ? videoResponse.find(e => e.response).response
        : videoResponse.response
    const result = response
        .engagementPanels.find(e => e.engagementPanelSectionListRenderer && engagementPanelIds.includes(e.engagementPanelSectionListRenderer.panelIdentifier))
        ?.engagementPanelSectionListRenderer.content.macroMarkersListRenderer.contents
        .map(content => content.macroMarkersListItemRenderer ? macroMarkersListItemRendererToChapter(content.macroMarkersListItemRenderer) : null)
        .filter(e => e ? true : false)
    return result ? result : []
}

function macroMarkersListItemRendererToChapter(renderer) {
    const title = renderer.title.simpleText
    const timestamp = renderer.timeDescription.simpleText
    const time = parseTimestamp(timestamp)
    return {
        title,
        timestamp,
        time
    }
}

export function descriptionFromVideoResponse(videoResponse) {
    try {
        const playerResponse = Array.isArray(videoResponse)
            ? videoResponse.find(e => e.playerResponse)?.playerResponse
            : videoResponse.playerResponse
        if (!playerResponse) {
            return ''
        }
        const videoDetails = typeof playerResponse === 'string'
            ? JSON.parse(playerResponse).videoDetails
            : playerResponse.videoDetails
        return videoDetails?.shortDescription || ''
    } catch (e) {
        console.error('Failed to extract description from video response', e)
        return ''
    }
}

export async function fetchVideo(videoId) {
    const response = await fetch(`https://www.youtube.com/watch?v=${videoId}&pbj=1`, {
        credentials: "omit",
        headers: {
            "X-Youtube-Client-Name": "1",
            "X-Youtube-Client-Version": INNERTUBE_CLIENT_VERSION
        }
    })
    return await response.json()
}

export function parseTimestamp(ts) {
    const parts = ts.split(':').reverse()
    const secs = parseInt(parts[0])
    if (secs > 59) {
        return null
    }
    const mins = parseInt(parts[1])
    if (mins > 59) {
        return null
    }
    const hours = parseInt(parts[2]) || 0
    return secs + (60 * mins) + (60 * 60 * hours)
}

const INNERTUBE_API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"
const INNERTUBE_CLIENT_NAME = "WEB"

export async function fetchPinnedCommentText(videoResponse) {
    const token = commentsContinuationToken(videoResponse)
    if (!token) {
        return ''
    }
    // Share setup across concurrent requests, but allow a later retry if registration fails.
    try {
        originRuleReady ??= configureOriginRule()
        await originRuleReady
    } catch (error) {
        originRuleReady = undefined
        console.error('Failed to configure the comment request rule', error)
        return ''
    }
    const commentsResponse = await fetchNext(token)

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

function commentsContinuationToken(videoResponse) {
    const response = Array.isArray(videoResponse)
        ? videoResponse.find(e => e.response)?.response
        : videoResponse.response
    const sections = response?.contents?.twoColumnWatchNextResults?.results?.results?.contents
    const section = sections?.find(e => e.itemSectionRenderer?.sectionIdentifier === 'comment-item-section')
    return section?.itemSectionRenderer.contents?.[0]?.continuationItemRenderer
        ?.continuationEndpoint?.continuationCommand?.token
}

async function fetchNext(continuation) {
    const body = {
        context: {
            client: {
                clientName: INNERTUBE_CLIENT_NAME,
                clientVersion: INNERTUBE_CLIENT_VERSION
            }
        },
        continuation
    }
    const response = await fetch(`${NEXT_URL}?key=${INNERTUBE_API_KEY}`, {
        method: "POST",
        credentials: "omit",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
    })

    return await response.json()
}

