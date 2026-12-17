import * as youtubei from './youtubei.js'

const MIN_NUM_CHAPTERS = 2

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === 'fetchChapters') {
        fetchChapters(request.videoId)
            .catch(e => {
                console.error(e)
                return []
            })
            .then(sendResponse)
        return true
    }
})

async function fetchChapters(videoId) {
    const videoResponse = await youtubei.fetchVideo(videoId)
    let chapters = youtubei.chaptersFromVideoResponse(videoResponse)
    if (chapters.length) {
        return chapters
    }

    chapters = fetchChaptersFromDescription(videoResponse)
    if (chapters.length) {
        return chapters
    }

    chapters = await fetchChaptersFromComments(videoResponse)
    return chapters
}

function fetchChaptersFromDescription(videoResponse) {
    const description = youtubei.descriptionFromVideoResponse(videoResponse)
    if (!description) {
        return []
    }

    const tsContexts = getTimestampContexts(description)
    return tsContexts.length >= MIN_NUM_CHAPTERS ? tsContexts : []
}

async function fetchChaptersFromComments(videoResponse) {
    const text = await youtubei.fetchPinnedCommentText(videoResponse)
    const tsContexts = getTimestampContexts(text)
    return tsContexts.length >= MIN_NUM_CHAPTERS ? tsContexts : []
}


function getTimestampContexts(text) {
    const timestampPattern = /^([\d:]+)\s+(\S.*)$/
    const chapters = []
    const lines = text.split(/\r?\n/)

    for (const line of lines) {
        const tsMatch = line.match(timestampPattern)
        if (tsMatch) {
            const timestamp = tsMatch[1]
            const title = tsMatch[2]
            const time = youtubei.parseTimestamp(timestamp)
            if (time === null) {
                continue
            }
            chapters.push({ title, timestamp, time })
        }
    }

    return youtubei.hasIncreasingTimestamps(chapters) ? chapters : []
}
