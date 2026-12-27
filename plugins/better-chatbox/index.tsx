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
	pendingReply?: unknown
	children?: ReactNode
	channel?: { id: string; guild_id?: string }
}>

// Returns the elements from `node` down to the first element matching `match`.
function pathTo(
	node: ReactNode,
	match: (element: Element) => boolean,
	depth = 0,
): Element[] | undefined {
	if (depth > 24 || !node || typeof node !== 'object') return
	if (Array.isArray(node)) {
		for (const child of node) {
			const path = pathTo(child, match, depth)
			if (path) return path
		}
		return
	}
	if (!isValidElement(node)) return
	const element = node as Element
	if (match(element)) return [element]
	const path = pathTo(element.props.children, match, depth + 1)
	return path && [element, ...path]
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
							deps ??= resolve()
							// Discord can mount the composer before its lazy dependencies are ready.
							if (!deps) return tree
							const { flux, avatar } = deps
							if (!tree) return tree
							const input = args[0] as Element['props'] | undefined
							// Find the native row by its channel controls, independent of button order.
							const path = pathTo(
								tree,
								el =>
									horizontal(styleOf(el)) &&
									toArray(el.props.children).some(
										child =>
											isValidElement<Element['props']>(child) &&
											(child.props.channel?.id ||
												child.props.channelId ||
												'pendingReply' in child.props),
									),
							)
							if (!path) return tree
							const row = path.at(-1)!
							const controls = pathTo(row, el => !!el.props.channel?.id)?.at(
								-1,
							)?.props
							const channel = controls?.channel ?? input?.channel
							if (!channel?.id) return tree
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
