import { themeYouBarShade } from './you-bar-shade'
import type { PluginApi } from '@valenced/plugins/types'
import type { ThemeBase, ThemesState } from '@valenced/themes-api/types'
import type { ReactElement, ReactNode } from 'react'
import type { StyleProp, ViewProps, ViewStyle } from 'react-native'

interface RootThemeContextModule {
	RootThemeContextProvider(props: unknown): unknown
	DisableCustomTheme: unknown
}

interface TokensModule {
	RawColor: unknown
	SemanticColor: unknown
	default: {
		internal: {
			getSemanticColorName(color: object): string
			resolveSemanticColor(
				theme: string,
				color: object,
				context?: { gradient?: object | null; isProfileTheme?: boolean },
			): string
		}
	}
}

interface TypingIndicatorModule {
	hasTypingIndicatorContent(...args: unknown[]): boolean
}

interface ChatInputScrimModule {
	ChatInputScrimGradient(props: {
		gradientHeight?: number
		inline?: boolean
		scrimBase?: string
	}): ReactElement<{ style: StyleProp<ViewStyle>; children?: ReactNode }>
}

interface ChatInputGuardModule {
	default(...args: unknown[]): ReactElement<{ children?: ReactNode }> | null
}

type ScopedThemesState = ThemesState & {
	background?: { areas?: { chat?: boolean } }
}

export interface ChatBackgroundOptions {
	/** Lets the background run behind the chat box and the bottom safe area, instead of a solid band. */
	seamless?: boolean
}

export function fixChatBackground(
	api: PluginApi,
	options: ChatBackgroundOptions = {},
) {
	themeYouBarShade(api)
	const { cleanup, plugin, unscoped } = api
	const { modules, patcher, react } = unscoped
	const { native, finders } = modules
	const { withName, withProps } = finders.filters
	const { View, StyleSheet } = react.ReactNative
	let selected: ScopedThemesState = JSON.parse(
		native.callNativeMethodSync('valenced.themes.getState', []),
	)
	const active = () =>
		selected.colors?.plugin === plugin.manifest.id &&
		(selected.background?.source === 'custom'
			? Boolean(selected.background.path)
			: selected.background?.source !== 'none')
	const chatWallpaperActive = () => {
		const areas = selected.background?.areas
		return active() && (!areas || areas.chat === true)
	}
	const composerColor = () => {
		const { ThemeStore } = unscoped.discord.flux.Stores
		if (!('theme' in ThemeStore)) return
		const base = ThemeStore.theme as ThemeBase
		return selected.colors?.values.semantic?.[base]
			?.MOBILE_TYPING_INDICATOR_BACKGROUND_DEFAULT
	}

	cleanup(
		finders.getModules(
			withProps<TokensModule>('RawColor', 'SemanticColor'),
			module => {
				const { internal } = module.default
				cleanup(
					patcher.instead(
						internal,
						'resolveSemanticColor',
						function (args, original) {
							const result = Reflect.apply(original, this, args)
							const [theme, color, context] = args
							if (
								active() &&
								context?.gradient &&
								!context.isProfileTheme &&
								/^#[0-9a-f]{6}00$/i.test(result) &&
								internal.getSemanticColorName(color) ===
									'MOBILE_FLOATINGBAR_BACKGROUND'
							) {
								// The wallpaper renderer clears this surface; keep the You bar's own color.
								return Reflect.apply(original, this, [
									theme,
									color,
									{ ...context, gradient: null },
								])
							}
							return result
						},
					),
				)
			},
			{ cached: true },
		),
		finders.getModules(
			withProps<RootThemeContextModule>(
				'RootThemeContextProvider',
				'DisableCustomTheme',
			),
			module => {
				cleanup(
					patcher.before(module, 'RootThemeContextProvider', args => {
						// Theme selections refresh this provider before chat renders.
						selected = JSON.parse(
							native.callNativeMethodSync('valenced.themes.getState', []),
						)
						return args
					}),
				)
			},
			{ cached: true },
		),
		finders.getModules(
			withProps<TypingIndicatorModule>('hasTypingIndicatorContent'),
			module => {
				cleanup(
					patcher.after(module, 'hasTypingIndicatorContent', result => {
						// Keep the solid chat background when the typing row disappears.
						return active() || result
					}),
				)
			},
			{ cached: true },
		),
		finders.getModules(
			withProps<ChatInputScrimModule>('ChatInputScrimGradient'),
			module => {
				cleanup(
					patcher.after(module, 'ChatInputScrimGradient', result => {
						if (!chatWallpaperActive()) return result
						if (options.seamless)
							return react.React.cloneElement(result, {
								style: [result.props.style, { opacity: 0 }],
							})
						const backgroundColor = composerColor()
						if (!backgroundColor || !Array.isArray(result.props.children))
							return result
						return react.React.cloneElement(result, {
							children: result.props.children.map(child => {
								if (
									!react.React.isValidElement<
										ViewProps & { colors?: string[] }
									>(child)
								)
									return child
								if (Array.isArray(child.props.colors))
									return react.React.cloneElement(child, {
										style: [child.props.style, { opacity: 0 }],
									})
								const style = StyleSheet.flatten(child.props.style)
								return child.type === View &&
									style?.flex === 1 &&
									style.backgroundColor
									? react.React.cloneElement(child, {
											style: [child.props.style, { backgroundColor }],
										})
									: child
							}),
						})
					}),
				)
			},
			{ cached: true },
		),
		finders.getModules(
			withName('ChatInputGuardWrapper'),
			module => {
				const guard = module as ChatInputGuardModule
				cleanup(
					patcher.after(guard, 'default', result => {
						if (
							!chatWallpaperActive() ||
							!Array.isArray(result?.props.children)
						)
							return result
						const backgroundColor = options.seamless
							? 'transparent'
							: composerColor()
						if (!backgroundColor) return result
						const children = result.props.children
						const backdrop = children.find(
							(child): child is ReactElement<ViewProps> => {
								if (
									!react.React.isValidElement<ViewProps>(child) ||
									child.type !== View ||
									child.props.pointerEvents !== 'none' ||
									child.props.children != null
								)
									return false
								const style = StyleSheet.flatten(child.props.style)
								return (
									style?.position === 'absolute' &&
									style.top === 0 &&
									style.bottom === 0 &&
									style.left === 0 &&
									style.right === 0 &&
									typeof style.backgroundColor === 'string'
								)
							},
						)
						if (!backdrop) return result
						return react.React.cloneElement(result, {
							children: children.map(child =>
								child === backdrop
									? react.React.cloneElement(backdrop, {
											style: [backdrop.props.style, { backgroundColor }],
										})
									: child,
							),
						})
					}),
				)
			},
			{ cached: true, returnNamespace: true },
		),
	)
	if (options.seamless) seeThroughChatInput(api, chatWallpaperActive)
}

/** `rgb(r,g,b)` or `#rrggbb` as lowercase `#rrggbb`. */
function toHex(color: string) {
	const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color)
	if (rgb)
		return `#${rgb
			.slice(1, 4)
			.map(c => Number(c).toString(16).padStart(2, '0'))
			.join('')}`
	if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase()
}

interface ForwardRefView {
	render(props: ViewProps, ref: unknown): unknown
}

/**
 * With a theme background, Discord fills the chat box's surroundings and the bottom safe area with a solid
 * colour it blends from the theme (ChatInputGuardWrapper and ChannelSafeAreaBottom). Discord holds those
 * components directly, so their exports can't be patched; instead, childless full-size views filled with
 * that blended colour render transparent. Discord produces it as an `rgb()` string, which theme tokens
 * never are, so it's learned from those views as they render.
 */
function seeThroughChatInput(
	{ cleanup, unscoped }: PluginApi,
	active: () => boolean,
) {
	const { View, StyleSheet } = unscoped.react.ReactNative
	const view = View as unknown as ForwardRefView
	const original = view.render
	const blended = new Set<string>()
	let enabled = true
	const render: ForwardRefView['render'] = function (
		this: unknown,
		props,
		ref,
	) {
		if (enabled && props?.children == null && active()) {
			const style = StyleSheet.flatten(props.style)
			const fill = style?.backgroundColor
			const hex = typeof fill === 'string' ? toHex(fill) : undefined
			if (hex) {
				if ((fill as string).startsWith('rgb(')) blended.add(hex)
				if (
					style.position === 'absolute' &&
					style.top === 0 &&
					style.bottom === 0 &&
					style.left === 0 &&
					style.right === 0 &&
					blended.has(hex)
				)
					props = {
						...props,
						style: [props.style, { backgroundColor: 'transparent' }],
					}
			}
		}
		return Reflect.apply(original, this, [props, ref])
	}
	view.render = render
	cleanup(() => {
		enabled = false
		// Another plugin may have wrapped View since; then this wrapper just stays inert.
		if (view.render === render) view.render = original
	})
}

declare module '@valenced/modules/native' {
	interface NativeMethods {
		'valenced.themes.getState': [[], string]
	}
}
