import { Suspense, type ComponentType } from 'react'
import type { RouteObject } from 'react-router-dom'
import { Skeleton } from '../ui/index.js'
import { HomeRedirect, NotFoundScreen, RouteErrorScreen, RouteGuard } from './screens.js'
import { ShellLayout } from './shell.js'
import { useSession } from './session-provider.js'
import type { FeatureModule, NavigationItem } from './types.js'

export function collectNavigation(features: readonly FeatureModule[]): NavigationItem[] {
  return features.flatMap((feature) => feature.navigation).sort((a, b) => a.order - b.order)
}

function PermittedHome({ navigation }: { navigation: readonly NavigationItem[] }) {
  const { can } = useSession()
  return <HomeRedirect items={navigation.filter((item) => can(item.permission))} />
}

export function createAppRoutes(
  features: readonly FeatureModule[],
  SignInFlow: ComponentType,
): RouteObject[] {
  const navigation = collectNavigation(features)
  const featureRoutes: RouteObject[] = features.flatMap((feature) =>
    feature.routes.map((route) => ({
      path: route.path,
      element: (
        <RouteGuard permission={route.permission}>
          <Suspense fallback={<Skeleton lines={4} />}>{route.element}</Suspense>
        </RouteGuard>
      ),
    })),
  )
  return [
    {
      path: '/',
      element: <ShellLayout navigation={navigation} SignInFlow={SignInFlow} />,
      errorElement: <RouteErrorScreen />,
      children: [
        { index: true, element: <PermittedHome navigation={navigation} /> },
        ...featureRoutes,
        { path: '*', element: <NotFoundScreen /> },
      ],
    },
  ]
}
