let currentHref
let currentVideo = {}
let controls

const observer = new MutationObserver(syncPlayer)
observer.observe(document, { childList: true, subtree: true })
syncPlayer()

function syncPlayer() {
    if (currentHref !== window.location.href) {
        currentHref = window.location.href
        const videoId = getVideoId()
        // An empty response may be a transient failure. Retry only on URL changes.
        if (videoId !== currentVideo.id || currentVideo.chapters?.length === 0) {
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
    const leftControls = player?.querySelector('.ytp-left-controls')

    // YouTube can move the old video or controls elsewhere in the same document.
    if (controls && (
        controls.video !== video ||
        controls.button.parentElement !== leftControls ||
        controls.menu.parentElement !== player
    )) {
        removeChaptersControls()
    }
    if (!controls && video && leftControls) {
        controls = createChaptersControls(currentVideo.chapters, player, video, leftControls)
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
    const chapterButton = e.target.closest('#__youtube-chapters-in-player__button')
    if (chapterButton) {
        toggleChaptersMenuVisibility()
    } else {
        hideChaptersMenu()
    }
}, true)

function createChaptersControls(chapters, player, video, leftControls) {
    const button = createChaptersButton(leftControls)
    const menu = createChaptersMenu(chapters, player, video)

    let currentChapterIndex = null
    const timeupdateListener = () => {
        const chapterIndex = getChapterIndex(chapters, video.currentTime)
        if (currentChapterIndex !== chapterIndex) {
            currentChapterIndex = chapterIndex
            selectChaptersMenuItemAtIndex(currentChapterIndex)
            setChaptersMenuButtonText(chapters[currentChapterIndex]?.title)
        }
    }
    timeupdateListener()
    video.addEventListener('timeupdate', timeupdateListener)
    return { video, button, menu, timeupdateListener }
}

function removeChaptersControls() {
    if (controls) {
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

    return chaptersContainer
}

function setChaptersMenuButtonText(text) {
    const buttonContent = document.querySelector('#__youtube-chapters-in-player__button .ytp-chapter-title-content')
    if (buttonContent) {
        buttonContent.textContent = text ? text : 'Chapters'
    }
}

function getChaptersMenu() {
    return document.querySelector('#__youtube-chapters-in-player__menu')
}

function createChaptersMenu(chapters, player, video) {
    const chaptersMenu = document.createElement('div')
    chaptersMenu.id = '__youtube-chapters-in-player__menu'
    chaptersMenu.classList.add('ytp-popup')
    chaptersMenu.classList.add('ytp-settings-menu')
    chaptersMenu.style.display = 'none'
    player.appendChild(chaptersMenu)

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
    nextChapterButton.addEventListener('click', e => {
        const chapterIndex = getChapterIndex(chapters, video.currentTime)
        if (chapterIndex >= chapters.length - 1) {
            return
        }
        const chapter = chapters[chapterIndex + 1]
        video.currentTime = chapter.time
    })
    buttons.appendChild(nextChapterButton)
    return chaptersMenu
}

function toChapterElement(chapter, video) {
    const itemElement = document.createElement('div')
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

function selectChaptersMenuItemAtIndex(chapterIndex) {
    const chaptersMenu = getChaptersMenu()
    if (!chaptersMenu) {
        return
    }
    const menuItems = chaptersMenu.querySelectorAll('.ytp-menuitem')
    for (let i = 0; i < menuItems.length; i++) {
        const menuItem = menuItems[i]
        if (i === chapterIndex) {
            menuItem.setAttribute('aria-checked', 'true')
        } else {
            menuItem.removeAttribute('aria-checked')
        }
    }
}

function toggleChaptersMenuVisibility() {
    if (isChaptersMenuVisible()) {
        hideChaptersMenu()
    } else {
        showChaptersMenu()
        adjustChaptersMenuSize()
        scrollChaptersMenuToCurrentChapter()
    }
}

function isChaptersMenuVisible() {
    const chaptersMenu = getChaptersMenu()
    return chaptersMenu && !chaptersMenu.style.display
}

function showChaptersMenu() {
    const chaptersMenu = getChaptersMenu()
    if (chaptersMenu) {
        chaptersMenu.style.display = ''
    }
}

function hideChaptersMenu() {
    const chaptersMenu = getChaptersMenu()
    if (chaptersMenu) {
        chaptersMenu.style.display = 'none'
    }
}

function adjustChaptersMenuSize() {
    const chaptersMenu = getChaptersMenu()
    if (!chaptersMenu) {
        return
    }
    const menuHeight = chaptersMenu.querySelector('.ytp-panel-menu').clientHeight
    const buttonsHeight = chaptersMenu.querySelector('#__youtube-chapters-in-player__menu__buttons').clientHeight
    chaptersMenu.style.height = (menuHeight + buttonsHeight) + 'px'
}

function scrollChaptersMenuToCurrentChapter() {
    const chaptersMenu = getChaptersMenu()
    if (!chaptersMenu) {
        return
    }
    const menuItem = chaptersMenu.querySelector('.ytp-menuitem[aria-checked="true"]')
    if (menuItem && menuItem.offsetParent !== null) {
        const panel = chaptersMenu.querySelector('.ytp-panel')
        panel.scrollTop = menuItem.offsetTop
    }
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

function getVideoId() {
    if (window.location.pathname === '/watch') {
        return parseParams(window.location.href)['v']
    } else if (window.location.pathname.startsWith('/embed/')) {
        return window.location.pathname.substring('/embed/'.length)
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
