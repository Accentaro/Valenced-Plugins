import { getModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { isValidElement } from 'react'
import { StyleSheet } from 'react-native'
import ChatboxAvatar from './ChatboxAvatar'
import ChatboxSurface from './ChatboxSurface'
import SettingsComponent, { defaults } from './Settings'
import type { ReactElement, ReactNode } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import type { AvatarModule, FluxUtils } from './discord'
import type { Settings } from './Settings'

type Memo = { type(...args: unknown[]): ReactNode }
type Element = ReactElement<{
	style?: unknown
	channelId?: string
	onTextFlushed?: unknown
	onRequestSend?: unknown
	children?: ReactNode
	channel?: { id: string; guild_id?: string }
}>

// Discord 358.15 always renders the editor, even when it omits both
// action groups. Its channel is supplied by ChatInput, not the buttons.
function editorPath(node: ReactNode, depth = 0): Element[] | undefined {
	if (depth > 24 || !node || typeof node !== 'object') return
	if (Array.isArray(node)) {
		for (const child of node) {
			const path = editorPath(child, depth + 1)
			if (path) return path
		}
		return
	}
	if (!isValidElement<Element['props']>(node)) return
	if ('onTextFlushed' in node.props && 'onRequestSend' in node.props) return []
	const path = editorPath(node.props.children, depth + 1)
	return path && [node, ...path]
}
const styleOf = (element: Element): ViewStyle =>
	StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {}

const horizontal = (style: ViewStyle) =>
	style.flexDirection === 'row' || style.flexDirection === 'row-reverse'

function closest(path: Element[], match: (style: ViewStyle) => boolean) {
	for (let i = path.length - 1; i >= 0; i--)
		if (match(styleOf(path[i]))) return path[i]
}

const toArray = (children: ReactNode) =>
	Array.isArray(children) ? children : [children]

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: defaults },
	SettingsComponent,
	start({ cleanup, plugin, jsonStorage }) {
		// ChatInput is memoised, so mounted chatboxes keep the unpatched render.
		if (plugin.startedLate) {
			plugin.requireReload()
			return
		}
		const reported = new Set<string>()
		function reportOnce(message: string) {
			if (reported.has(message)) return
			reported.add(message)
			plugin.reportError(message)
		}
		let dependencyTimer: ReturnType<typeof setTimeout> | undefined
		cleanup(() => clearTimeout(dependencyTimer))
		const onError = (error: unknown) => plugin.reportError(error)
		// Patch ChatInput as soon as it finishes importing, before its first
		// render. Discord requires its dependencies inline, so they are looked
		// up on the first render instead.
		let deps: { flux: FluxUtils; avatar: AvatarModule } | undefined
		const resolve = () => {
			const [flux] = lookupModule(
				withProps<FluxUtils>('useStateFromStoresObject'),
			)
			const [avatar] = lookupModule(
				withProps<AvatarModule>('AvatarSizes', 'getStatusSize'),
			)
			if (flux && avatar) return { flux, avatar }
		}
		cleanup(
			getModuleWithImportedPath<{ default: Memo }>(
				'modules/chat_input/native/ChatInput.tsx',
				({ default: chatInput }) => {
					if (typeof chatInput?.type !== 'function') {
						plugin.reportError('The chatbox is unavailable.')
						return
					}
					cleanup(
						instead(chatInput, 'type', function (args, original) {
							const tree = Reflect.apply(original, this, args)
							if (!tree) return tree
							deps ??= resolve()
							if (!deps) {
								// Give lazy modules time to load before reporting a missing dependency.
								dependencyTimer ??= setTimeout(() => {
									if (!deps)
										reportOnce(
											'The chatbox is waiting for the avatar or Flux module. Try reloading Discord.',
										)
								}, 3000)
								return tree
							}
							const { flux, avatar } = deps
							const input = args[0] as Element['props'] | undefined
							const path = editorPath(tree)
							if (!path) {
								reportOnce(
									'Could not find the Discord message editor inside ChatInput.',
								)
								return tree
							}
							const row = closest(path, horizontal)
							if (!row) {
								reportOnce(
									'Found the message editor, but could not find its input row.',
								)
								return tree
							}
							const channel =
								input?.channel ??
								(input?.channelId ? { id: input.channelId } : undefined)
							if (!channel?.id) {
								reportOnce(
									'Found the message editor, but ChatInput supplied no channel.',
								)
								return tree
							}
							const avatarProps = {
								channel,
								storage: jsonStorage,
								flux,
								avatar,
								onError,
							}
							// Some layouts leave the composer unclipped. Use the rounded
							// container or the input row itself for the custom background.
							const box =
								closest(path, s => s.overflow === 'hidden') ??
								closest(
									path,
									s => typeof s.borderRadius === 'number' && s.borderRadius > 0,
								) ??
								row
							// Discord builds these elements fresh on every render.
							row.props.children = [
								<ChatboxAvatar
									key="vc-better-chatbox-avatar"
									{...avatarProps}
								/>,
								...toArray(row.props.children),
							]
							// The avatar spills over the chatbox's edges, so the chatbox
							// stops clipping and its background clips itself instead.
							const boxStyle = styleOf(box)
							box.props.style = [box.props.style, { overflow: 'visible' }]
							box.props.children = (
								<ChatboxSurface
									storage={jsonStorage}
									radius={
										(typeof boxStyle.borderRadius === 'number'
											? boxStyle.borderRadius
											: 0) - (boxStyle.borderWidth ?? 0)
									}
								>
									{box.props.children}
								</ChatboxSurface>
							)
							return tree
						}),
					)
				},
			),
		)
	},
	stop({ plugin }) {
		plugin.requireReload()
	},
})
