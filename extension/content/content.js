let currentHref
let currentVideo = {}
let controls

const isEmbed = window.location.pathname.startsWith('/embed/')
const observer = new MutationObserver(syncPlayer)
const observerOptions = { childList: true, subtree: true }
if (isEmbed) {
    observerOptions.attributeFilter = ['href']
}
observer.observe(document, observerOptions)
syncPlayer()

function syncPlayer() {
    const urlChanged = currentHref !== window.location.href
    if (urlChanged || isEmbed) {
        currentHref = window.location.href
        const videoId = getVideoId(urlChanged)
        // An empty response may be a transient failure. Retry only on URL changes.
        if (videoId !== currentVideo.id || (urlChanged && currentVideo.chapters?.length === 0)) {
            removeChaptersControls()
            currentVideo = { id: videoId }
            if (videoId) {
                loadChapters(currentVideo)
            }
        }
    }

    if (!currentVideo.chapters?.length) {
        return
    }

    const player = document.getElementById('movie_player')
    const video = player?.querySelector('video')
    let leftControls = player?.querySelector('.ytp-left-controls')
    let menuHost = player
    // Some embeds render the controls in an overlay outside the video player.
    if (!leftControls && isEmbed) {
        menuHost = document.getElementById('player-controls')
        leftControls = menuHost?.querySelector('player-time-display')
    }

    // YouTube can move the old video or controls elsewhere in the same document.
    if (controls && (
        controls.video !== video ||
        controls.button.parentElement !== leftControls ||
        controls.menu.parentElement !== menuHost
    )) {
        removeChaptersControls()
    }
    if (!controls && video && leftControls) {
        controls = createChaptersControls(currentVideo.chapters, menuHost, video, leftControls)
    }
}

async function loadChapters(target) {
    const chapters = await fetchChapters(target.id)
    if (target === currentVideo) {
        target.chapters = chapters ?? []
        syncPlayer()
    }
}

document.addEventListener('click', e => {
    if (!controls) {
        return
    }
    const { button, trigger, menu } = controls
    if (button.contains(e.target) && menu.style.display === 'none') {
        menu.style.display = ''
        trigger.setAttribute('aria-expanded', 'true')
        adjustChaptersMenuSize(menu)
        focusCurrentChapter(menu)
    } else if (menu.style.display !== 'none') {
        closeChaptersMenu()
    }
}, true)

function closeChaptersMenu() {
    const { trigger, menu } = controls
    const restoreFocus = menu.contains(document.activeElement)
    menu.style.display = 'none'
    trigger.setAttribute('aria-expanded', 'false')
    if (restoreFocus) {
        trigger.focus({ preventScroll: true })
    }
}

function createChaptersControls(chapters, menuHost, video, leftControls) {
    const { button, trigger, title } = createChaptersButton(leftControls)
    const { menu, items } = createChaptersMenu(chapters, menuHost, video)
    trigger.setAttribute('aria-controls', menu.id)
    trigger.setAttribute('aria-expanded', 'false')
    menu.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.stopPropagation()
            closeChaptersMenu()
        }
    })
    if (menuHost.id === 'player-controls') {
        // A click on the overlay also toggles playback.
        button.addEventListener('click', e => e.stopPropagation())
    }

    let currentChapterIndex = null
    const timeupdateListener = () => {
        const chapterIndex = getChapterIndex(chapters, video.currentTime)
        if (currentChapterIndex !== chapterIndex) {
            items[currentChapterIndex]?.removeAttribute('aria-current')
            items[chapterIndex]?.setAttribute('aria-current', 'true')
            title.textContent = chapters[chapterIndex]?.title || 'Chapters'
            currentChapterIndex = chapterIndex
        }
    }
    timeupdateListener()
    video.addEventListener('seeking', timeupdateListener)
    video.addEventListener('timeupdate', timeupdateListener)
    return { video, button, trigger, menu, timeupdateListener }
}

function removeChaptersControls() {
    if (controls) {
        controls.video.removeEventListener('seeking', controls.timeupdateListener)
        controls.video.removeEventListener('timeupdate', controls.timeupdateListener)
        controls.button.remove()
        controls.menu.remove()
        controls = null
    }
}

function createChaptersButton(leftControls) {
    const chaptersContainer = document.createElement('div')
    chaptersContainer.id = '__youtube-chapters-in-player__button'
    chaptersContainer.classList.add('ytp-chapter-container')
    leftControls.appendChild(chaptersContainer)

    const button = document.createElement('button')
    button.classList.add('ytp-button')
    button.classList.add('ytp-chapter-title')
    button.classList.add('ytp-autohide-fade-transition')
    chaptersContainer.appendChild(button)

    const dot = document.createElement('span')
    dot.classList.add('ytp-chapter-title-prefix')
    dot.setAttribute('aria-hidden', 'true')
    dot.textContent = '•'
    button.appendChild(dot)

    const content = document.createElement('div')
    content.classList.add('ytp-chapter-title-content')
    button.appendChild(content)

    return { button: chaptersContainer, trigger: button, title: content }
}

function createChaptersMenu(chapters, menuHost, video) {
    const chaptersMenu = document.createElement('div')
    chaptersMenu.id = '__youtube-chapters-in-player__menu'
    chaptersMenu.classList.add('ytp-popup')
    chaptersMenu.classList.add('ytp-settings-menu')
    chaptersMenu.style.display = 'none'
    menuHost.appendChild(chaptersMenu)

    const panelElement = document.createElement('div')
    panelElement.classList.add('ytp-panel')
    chaptersMenu.appendChild(panelElement)

    const menuElement = document.createElement('div')
    menuElement.classList.add('ytp-panel-menu')
    panelElement.appendChild(menuElement)

    for (const chapter of chapters) {
        menuElement.appendChild(toChapterElement(chapter, video))
    }

    const buttons = document.createElement('div')
    buttons.id = '__youtube-chapters-in-player__menu__buttons'
    chaptersMenu.appendChild(buttons)

    const prevChapterButton = document.createElement('button')
    prevChapterButton.id = '__youtube-chapters-in-player__menu__buttons__prev'
    prevChapterButton.classList.add('ytp-button')
    prevChapterButton.classList.add('ytp-menuitem')
    prevChapterButton.textContent = '<'
    prevChapterButton.setAttribute('aria-label', 'Previous chapter')
    prevChapterButton.addEventListener('click', e => {
        const chapterIndex = getChapterIndex(chapters, video.currentTime)
        if (chapterIndex <= 0) {
            return
        }
        const chapter = chapters[chapterIndex - 1]
        video.currentTime = chapter.time
    })
    buttons.appendChild(prevChapterButton)

    const nextChapterButton = document.createElement('button')
    nextChapterButton.id = '__youtube-chapters-in-player__menu__buttons__next'
    nextChapterButton.classList.add('ytp-button')
    nextChapterButton.classList.add('ytp-menuitem')
    nextChapterButton.textContent = '>'
    nextChapterButton.setAttribute('aria-label', 'Next chapter')
    nextChapterButton.addEventListener('click', e => {
        const chapterIndex = getChapterIndex(chapters, video.currentTime)
        if (chapterIndex >= chapters.length - 1) {
            return
        }
        const chapter = chapters[chapterIndex + 1]
        video.currentTime = chapter.time
    })
    buttons.appendChild(nextChapterButton)
    return { menu: chaptersMenu, items: menuElement.children }
}

function toChapterElement(chapter, video) {
    const itemElement = document.createElement('button')
    itemElement.classList.add('ytp-menuitem')
    itemElement.addEventListener('click', e => {
        video.currentTime = chapter.time
    })

    const iconElement = document.createElement('div')
    iconElement.classList.add('ytp-menuitem-icon')
    itemElement.appendChild(iconElement)

    const labelElement = document.createElement('div')
    labelElement.classList.add('ytp-menuitem-label')
    labelElement.textContent = chapter.title
    itemElement.appendChild(labelElement)

    const contentElement = document.createElement('div')
    contentElement.classList.add('ytp-menuitem-content')
    contentElement.textContent = chapter.timestamp
    itemElement.appendChild(contentElement)

    return itemElement
}

function adjustChaptersMenuSize(chaptersMenu) {
    const menuHeight = chaptersMenu.querySelector('.ytp-panel-menu').clientHeight
    const buttonsHeight = chaptersMenu.querySelector('#__youtube-chapters-in-player__menu__buttons').clientHeight
    chaptersMenu.style.height = (menuHeight + buttonsHeight) + 'px'
}

function focusCurrentChapter(chaptersMenu) {
    const item = chaptersMenu.querySelector('[aria-current="true"]') || chaptersMenu.querySelector('.ytp-menuitem')
    chaptersMenu.querySelector('.ytp-panel').scrollTop = item.offsetTop
    item.focus({ preventScroll: true })
}

function getChapterIndex(chapters, time) {
    for (let i = chapters.length - 1; i >= 0; i--) {
        if (time >= chapters[i].time) {
            return i
        }
    }
    return -1
}

function fetchChapters(videoId) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'fetchChapters', videoId }, resolve)
    })
}

function getVideoId(urlChanged) {
    if (window.location.pathname === '/watch') {
        return parseParams(window.location.href)['v']
    } else if (isEmbed) {
        // The iframe URL stays fixed when YouTube loads another video.
        const title = document.querySelector('a.ytmVideoInfoVideoTitle, a.ytp-title-link')
        const id = title?.href && parseParams(title.href).v
        return id || (!urlChanged && currentVideo.id) || window.location.pathname.substring('/embed/'.length)
    } else {
        return null
    }
}

function parseParams(href) {
    const noHash = href.split('#')[0]
    const paramString = noHash.split('?')[1]
    const params = {}
    if (paramString) {
        const paramsArray = paramString.split('&')
        for (const kv of paramsArray) {
            const tmparr = kv.split('=')
            params[tmparr[0]] = tmparr[1]
        }
    }
    return params
}
