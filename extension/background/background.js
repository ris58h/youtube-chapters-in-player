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
    const nativeChapters = youtubei.chaptersFromVideoResponse(videoResponse)
    if (nativeChapters.length) {
        return nativeChapters
    }

    const { description, duration } = youtubei.videoDetailsFromResponse(videoResponse)
    const descriptionChapters = chaptersFromText(description, duration)
    if (descriptionChapters.length) {
        return descriptionChapters
    }

    const pinnedText = await youtubei.fetchPinnedCommentText(videoResponse)
    return chaptersFromText(pinnedText, duration)
}

function chaptersFromText(text, duration) {
    const timestampPattern = /^([\d:]+)\s+(\S.*)$/
    const chapters = []
    const lines = text.split(/\r?\n/)

    for (const line of lines) {
        const tsMatch = line.match(timestampPattern)
        if (tsMatch) {
            const timestamp = tsMatch[1]
            const title = tsMatch[2]
            const time = youtubei.parseTimestamp(timestamp)
            if (time === null || time >= duration) {
                continue
            }
            chapters.push({ title, timestamp, time })
        }
    }

    return chapters.length >= MIN_NUM_CHAPTERS && youtubei.hasIncreasingTimestamps(chapters) ? chapters : []
}
