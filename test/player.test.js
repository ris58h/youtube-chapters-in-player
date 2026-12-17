import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const script = readFileSync(new URL('../extension/content/content.js', import.meta.url), 'utf8')

function fixture() {
    const location = new URL('https://www.youtube.com/watch?v=A')
    const requests = []
    const elements = {}
    const player = { querySelector: selector => elements[selector] }
    const title = {}
    let update, onClick
    const context = {
        window: { location },
        document: {
            location,
            addEventListener(type, listener) { if (type === 'click') onClick = listener },
            getElementById: id => elements[id]
        },
        MutationObserver: class {
            constructor(callback) { update = callback }
            observe() {}
        },
        chrome: { runtime: { sendMessage: (request, reply) => requests.push({ ...request, reply }) } }
    }
    runInNewContext(script, context)

    // Stub only the two UI builders so we can track mounts without a browser DOM.
    const buttons = []
    const menus = []
    function mount(list, parentElement) {
        const element = {
            parentElement,
            isConnected: true,
            remove() {
                this.parentElement = null
                this.isConnected = false
            }
        }
        list.push(element)
        return element
    }
    context.createChaptersButton = leftControls => {
        const button = mount(buttons, leftControls)
        button.contains = target => target === button || target === title
        return { button, title }
    }
    context.createChaptersMenu = (chapters, player) => {
        const menu = mount(menus, player)
        menu.style = { display: 'none' }
        menu.querySelector = () => ({ clientHeight: 10, offsetParent: null })
        menu.items = chapters.map(() => ({
            setAttribute(name, value) { this[name] = value },
            removeAttribute(name) { delete this[name] }
        }))
        return { menu, items: menu.items }
    }

    return {
        elements, player, title, buttons, menus, requests, update,
        click(target) { onClick({ target }) },
        navigate(path) {
            location.href = new URL(path, location).href
            update()
        },
        async reply(index, name) {
            requests[index].reply([{ title: name, time: 0 }, { title: 'Later', time: 30 }])
            await Promise.resolve()
        }
    }
}

function video() {
    return Object.assign(new EventTarget(), { currentTime: 0, isConnected: true })
}

test('waits for the player, control bar and video before mounting once', async () => {
    const f = fixture()
    await f.reply(0, 'Intro')
    f.elements.movie_player = f.player
    f.update()
    f.elements['.ytp-left-controls'] = {}
    f.update()
    assert.equal(f.buttons.length, 0)
    assert.equal(f.menus.length, 0)

    f.elements.video = video()
    f.update()
    f.update()
    assert.equal(f.buttons.length, 1)
    assert.equal(f.menus.length, 1)
    assert.equal(f.title.textContent, 'Intro')
    assert.equal(f.requests.length, 1)
})

test('clicks toggle the mounted menu and playback moves the chapter selection', async () => {
    const f = fixture()
    f.elements.movie_player = f.player
    f.elements.video = video()
    f.elements['.ytp-left-controls'] = {}
    await f.reply(0, 'Intro')
    const menu = f.menus[0]
    f.click(f.title)
    assert.equal(menu.style.display, '')
    assert.equal(menu.items[0]['aria-checked'], 'true')
    f.elements.video.currentTime = 45
    f.elements.video.dispatchEvent(new Event('timeupdate'))
    assert.equal(menu.items[0]['aria-checked'], undefined)
    assert.equal(menu.items[1]['aria-checked'], 'true')
    f.click(f.title)
    assert.equal(menu.style.display, 'none')
    f.click(f.title)
    f.click(f.player)
    assert.equal(menu.style.display, 'none')
})

test('a replaced video gets the current chapters and the old listener is detached', async () => {
    const f = fixture()
    const first = video()
    f.elements.movie_player = f.player
    f.elements.video = first
    await f.reply(0, 'Intro')
    assert.equal(f.buttons.length, 0)
    f.elements['.ytp-left-controls'] = {}
    f.update()
    first.isConnected = false
    const second = video()
    second.currentTime = 45
    f.elements.video = second
    f.update()
    assert.equal(f.buttons[0].isConnected, false)
    assert.equal(f.menus[0].isConnected, false)
    assert.equal(f.title.textContent, 'Later')
    second.currentTime = 0
    second.dispatchEvent(new Event('timeupdate'))
    first.currentTime = 45
    first.dispatchEvent(new Event('timeupdate'))
    assert.equal(f.title.textContent, 'Intro')
    assert.equal(f.requests.length, 1)
})

test('navigation discards waiting chapters and ignores stale replies even after returning to a video', async () => {
    const f = fixture()
    f.navigate('/watch?v=A&t=15s')
    f.navigate('/watch?v=B')
    await f.reply(1, 'B')
    f.navigate('/watch?v=A')
    f.elements.movie_player = f.player
    f.elements.video = video()
    f.elements['.ytp-left-controls'] = {}
    f.update()
    await f.reply(0, 'Old A')
    assert.equal(f.buttons.length, 0)
    await f.reply(2, 'Current A')
    assert.equal(f.title.textContent, 'Current A')
    assert.deepEqual(f.requests.map(r => r.videoId), ['A', 'B', 'A'])
    f.navigate('/')
    assert.equal(f.buttons[0].isConnected, false)
    assert.equal(f.menus[0].isConnected, false)
})

test('switches to the active video even if the old video stays connected', async () => {
    const f = fixture()
    const old = video()
    f.elements.movie_player = f.player
    f.elements.video = old
    f.elements['.ytp-left-controls'] = {}
    await f.reply(0, 'Intro')

    const active = video()
    f.elements.video = active
    f.update()
    assert.equal(old.isConnected, true)
    old.currentTime = 45
    old.dispatchEvent(new Event('timeupdate'))
    assert.equal(f.title.textContent, 'Intro')
    active.currentTime = 45
    active.dispatchEvent(new Event('timeupdate'))
    assert.equal(f.title.textContent, 'Later')
    assert.equal(f.requests.length, 1)
})

test('moves controls to the active player and control bar when old nodes remain connected', async () => {
    const f = fixture()
    f.elements.movie_player = f.player
    f.elements.video = video()
    f.elements['.ytp-left-controls'] = {}
    await f.reply(0, 'Intro')

    f.elements['.ytp-left-controls'] = {}
    f.update()
    assert.equal(f.buttons.at(-1).parentElement, f.elements['.ytp-left-controls'])
    f.elements.movie_player = { ...f.player }
    f.update()
    assert.equal(f.menus.at(-1).parentElement, f.elements.movie_player)
    assert.equal(f.buttons.filter(button => button.isConnected).length, 1)
    assert.equal(f.menus.filter(menu => menu.isConnected).length, 1)
    assert.equal(f.requests.length, 1)
})

test('retries an empty lookup only on navigation and reuses pending or populated results', async () => {
    const f = fixture()
    f.elements.movie_player = f.player
    f.elements.video = video()
    f.elements['.ytp-left-controls'] = {}
    f.requests[0].reply([])
    await Promise.resolve()
    f.update()
    assert.equal(f.requests.length, 1)
    f.navigate('/watch?v=A&t=10s')
    assert.equal(f.requests.length, 2)
    f.navigate('/watch?v=A&t=20s')
    assert.equal(f.requests.length, 2)
    await f.reply(1, 'Recovered')
    f.navigate('/watch?v=A&t=30s')
    assert.equal(f.requests.length, 2)
    assert.equal(f.buttons.length, 1)
    assert.equal(f.title.textContent, 'Recovered')
})
