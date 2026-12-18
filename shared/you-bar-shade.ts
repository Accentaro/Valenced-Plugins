import type { PluginApi } from '@valenced/plugins/types'
import type { ThemeBase, ThemesState } from '@valenced/themes-api/types'
import type { ReactElement, ReactNode } from 'react'
import type { ViewProps } from 'react-native'

type Shade = ReactElement<{ children?: ReactNode }> | ReactNode[] | null
type ShadeProps = ViewProps & { colors?: string[] }

interface SharedShade {
	users: number
	dispose(): void
}

const shadeKey = Symbol.for('benjii.dev.theme.youBarShade')

export function themeYouBarShade({ cleanup, plugin, unscoped }: PluginApi) {
	// The color themes each bundle this helper. They share one native shade hook.
	const shared = globalThis as unknown as Record<
		symbol,
		SharedShade | undefined
	>
	if (!shared[shadeKey]) {
		shared[shadeKey] = { users: 0, dispose: installShade(unscoped) }
		if (plugin.startedLate) plugin.requireReload()
	}
	const shade = shared[shadeKey]
	shade.users++
	cleanup(() => {
		if (--shade.users) return
		shade.dispose()
		delete shared[shadeKey]
	})
}

function installShade({
	discord,
	modules,
	patcher,
	react,
}: PluginApi['unscoped']) {
	const {
		React,
		ReactNative: { View, StyleSheet },
	} = react
	let active = true
	let unpatch: (() => unknown) | undefined

	function ThemedShade({
		children: shade,
	}: {
		children: Exclude<Shade, null>
	}) {
		const { useThemeContext } = discord.design.Design as unknown as {
			useThemeContext(): { theme: ThemeBase }
		}
		const { theme } = useThemeContext()
		if (!active) return shade

		const selection: ThemesState = JSON.parse(
			modules.native.callNativeMethodSync('valenced.themes.getState', []),
		)
		if (!selection.colors) return shade
		const palette = selection.colors.values.semantic?.[theme]
		const tokens = discord.common.tokens.Tokens.default
		const color =
			palette?.MOBILE_FLOATINGBAR_BACKGROUND_SCRIM ??
			palette?.BACKGROUND_BASE_LOWER ??
			tokens.internal.resolveSemanticColor(
				theme,
				tokens.colors.BACKGROUND_BASE_LOWER,
			)
		if (!/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(color)) return shade

		const fill = color.slice(0, 7)
		const children = Array.isArray(shade) ? shade : shade.props.children
		if (!Array.isArray(children)) return shade
		const recolored = children.map(child => {
			if (!React.isValidElement<ShadeProps>(child)) return child
			if (child.props.colors?.length === 2)
				return React.cloneElement(child, { colors: [`${fill}00`, fill] })

			const style = StyleSheet.flatten(child.props.style)
			return child.type === View &&
				child.props.children == null &&
				style?.position === 'absolute' &&
				style.bottom === 0 &&
				typeof style.backgroundColor === 'string'
				? React.cloneElement(child, {
						style: [child.props.style, { backgroundColor: fill }],
					})
				: child
		})
		return Array.isArray(shade)
			? recolored
			: React.cloneElement(shade, { children: recolored })
	}

	const unsubscribe = discord.utils.modules.finders.getModuleWithImportedPath<{
		default: { type(): Shade }
	}>(
		'modules/main_tabs_v2/native/you_bar/YouBarFloatingShade.tsx',
		({ default: shade }) => {
			if (!active || typeof shade?.type !== 'function') return
			// Watch Discord's theme context before Server Drawer wraps the native shade.
			unpatch = patcher.after(
				shade,
				'type',
				result =>
					result && React.createElement(ThemedShade, { children: result }),
				{ priority: 1 },
			)
		},
	)
	return () => {
		active = false
		unsubscribe()
		unpatch?.()
	}
}
