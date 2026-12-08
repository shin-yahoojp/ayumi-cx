function handler(event) {
  var request = event.request
  var uri = request.uri

  if (uri === '/' || uri === '/admin') {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: { location: { value: '/admin/' } },
    }
  }

  if (uri.charAt(uri.length - 1) === '/') {
    request.uri = uri + 'index.html'
    return request
  }

  var lastSegment = uri.substring(uri.lastIndexOf('/') + 1)
  if (uri.indexOf('/admin/') === 0 && lastSegment.indexOf('.') === -1) {
    request.uri = '/admin/index.html'
  }
  return request
}
