// Pro sources reach `@talex-touch/utils/network`, whose path helpers import the untyped
// `path-browserify`; declaration generation follows them through the `.vue` files.
declare module 'path-browserify' {
  import type * as path from 'node:path'

  const pathBrowserify: typeof path
  export = pathBrowserify
}
