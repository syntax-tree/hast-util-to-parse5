/**
 * @import {Comment, Doctype, Element, Nodes, RootContent, Root, Text} from 'hast'
 * @import {DefaultTreeAdapterMap, Token} from 'parse5'
 * @import {Schema} from 'property-information'
 */

/**
 * @typedef {DefaultTreeAdapterMap['document']} Parse5Document
 * @typedef {DefaultTreeAdapterMap['documentFragment']} Parse5Fragment
 * @typedef {DefaultTreeAdapterMap['element']} Parse5Element
 * @typedef {DefaultTreeAdapterMap['node']} Parse5Nodes
 * @typedef {DefaultTreeAdapterMap['documentType']} Parse5Doctype
 * @typedef {DefaultTreeAdapterMap['commentNode']} Parse5Comment
 * @typedef {DefaultTreeAdapterMap['textNode']} Parse5Text
 * @typedef {DefaultTreeAdapterMap['parentNode']} Parse5Parent
 * @typedef {Token.Attribute} Parse5Attribute
 *
 * @typedef {Exclude<Parse5Nodes, Parse5Document | Parse5Fragment>} Parse5Content
 */

/**
 * @typedef Options
 *   Configuration.
 * @property {Space | null | undefined} [space='html']
 *   Which space the document is in (default: `'html'`);
 *   `svg` and `math` elements in HTML switch to SVG and MathML,
 *   and integration points in them (such as `foreignObject`) switch back.
 */

/**
 * @typedef {'html' | 'svg'} Space
 *   Namespace.
 *
 * @typedef State
 *   Info passed around about the current state.
 * @property {Space | 'mathml'} space
 *   Space of the parent element, or the root.
 * @property {'annotation' | 'html' | 'text' | undefined} integration
 *   Kind of integration point the parent element is:
 *   HTML (`'html'`), MathML text (`'text'`), or `annotation-xml` without an
 *   HTML encoding (`'annotation'`).
 */

import {stringify as commas} from 'comma-separated-tokens'
import {ok as assert} from 'devlop'
import {find, html, svg} from 'property-information'
import {stringify as spaces} from 'space-separated-tokens'
import {webNamespaces} from 'web-namespaces'
import {zwitch} from 'zwitch'

/** @type {Options} */
const emptyOptions = {}

/**
 * SVG elements that are HTML integration points: their children are HTML.
 *
 * @type {ReadonlySet<string>}
 */
const htmlIntegrationPoints = new Set(['desc', 'foreignObject', 'title'])

/**
 * MathML text integration points: their children are HTML,
 * except `mglyph` and `malignmark`, which stay MathML.
 *
 * @type {ReadonlySet<string>}
 */
const mathmlTextIntegrationPoints = new Set(['mi', 'mn', 'mo', 'ms', 'mtext'])

/** @type {(node: Nodes, state: State) => Parse5Nodes} */
const one = zwitch('type', {
  invalid,
  unknown,
  handlers: {root, element, text, comment, doctype}
})

/**
 * Transform a hast tree to a `parse5` AST.
 *
 * @param {Nodes} tree
 *   Tree to transform.
 * @param {Options | null | undefined} [options]
 *   Configuration (optional).
 * @returns {Parse5Nodes}
 *   `parse5` node.
 */
export function toParse5(tree, options) {
  const settings = options || emptyOptions
  return one(tree, {space: settings.space || 'html', integration: undefined})
}

/**
 * Fail when a non-node is found in the tree.
 *
 * @param {unknown} node
 *   Unknown value.
 * @returns {never}
 *   Never.
 */
function invalid(node) {
  throw new Error('Expected node, not `' + node + '`')
}

/**
 * Fail when a node with an unknown type is found in the tree.
 *
 * @param {unknown} node_
 *   Unknown node.
 * @returns {never}
 *   Never.
 */
function unknown(node_) {
  // `type` is guaranteed by runtime JS.
  const node = /** @type {Nodes} */ (node_)
  throw new Error('Cannot compile unknown node `' + node.type + '`')
}

/**
 * Transform a root to a document.
 *
 * @param {Root} node
 *   Node (hast) to transform.
 * @param {State} state
 *   Info passed around about the current state.
 * @returns {Parse5Document}
 *   Parse5 node.
 */
function root(node, state) {
  /** @type {Parse5Document} */
  const result = {
    nodeName: '#document',
    // @ts-expect-error: `parse5` uses enums, which are actually strings.
    mode: (node.data || {}).quirksMode ? 'quirks' : 'no-quirks',
    childNodes: []
  }
  result.childNodes = all(node.children, result, state)
  patch(node, result)
  return result
}

/**
 * Transform a root to a document fragment.
 *
 * @param {Root} node
 *   Node (hast) to transform.
 * @param {State} state
 *   Info passed around about the current state.
 * @returns {Parse5Fragment}
 *   Parse5 node.
 */
function fragment(node, state) {
  /** @type {Parse5Fragment} */
  const result = {nodeName: '#document-fragment', childNodes: []}
  result.childNodes = all(node.children, result, state)
  patch(node, result)
  return result
}

/**
 * Transform a doctype.
 *
 * @param {Doctype} node
 *   Node (hast) to transform.
 * @returns {Parse5Doctype}
 *   Parse5 node.
 */
function doctype(node) {
  /** @type {Parse5Doctype} */
  const result = {
    nodeName: '#documentType',
    name: 'html',
    publicId: '',
    systemId: '',
    parentNode: null
  }

  patch(node, result)
  return result
}

/**
 * Transform a text.
 *
 * @param {Text} node
 *   Node (hast) to transform.
 * @returns {Parse5Text}
 *   Parse5 node.
 */
function text(node) {
  /** @type {Parse5Text} */
  const result = {
    nodeName: '#text',
    value: node.value,
    parentNode: null
  }
  patch(node, result)
  return result
}

/**
 * Transform a comment.
 *
 * @param {Comment} node
 *   Node (hast) to transform.
 * @returns {Parse5Comment}
 *   Parse5 node.
 */
function comment(node) {
  /** @type {Parse5Comment} */
  const result = {
    nodeName: '#comment',
    data: node.value,
    parentNode: null
  }

  patch(node, result)

  return result
}

/**
 * Transform an element.
 *
 * @param {Element} node
 *   Node (hast) to transform.
 * @param {State} state
 *   Info passed around about the current state.
 * @returns {Parse5Element}
 *   Parse5 node.
 */
function element(node, state) {
  const {integration} = state
  let {space} = state

  // Switch to HTML in integration points, like the HTML parser.
  // See: <https://html.spec.whatwg.org/#tree-construction-dispatcher>.
  if (
    integration === 'html' ||
    (integration === 'text' &&
      node.tagName !== 'mglyph' &&
      node.tagName !== 'malignmark') ||
    (integration === 'annotation' && node.tagName === 'svg')
  ) {
    space = 'html'
  }

  // Switch automatically from HTML to SVG on `<svg>`, MathML on `<math>`.
  if (space === 'html') {
    const name = node.tagName.toLowerCase()
    if (name === 'svg') {
      space = 'svg'
    } else if (name === 'math') {
      space = 'mathml'
    }
  }

  const currentSchema = space === 'svg' ? svg : html

  /** @type {Array<Parse5Attribute>} */
  const attrs = []

  if (node.properties) {
    for (const prop in node.properties) {
      if (prop !== 'children' && Object.hasOwn(node.properties, prop)) {
        const result = createProperty(
          currentSchema,
          prop,
          node.properties[prop]
        )

        if (result) {
          attrs.push(result)
        }
      }
    }
  }

  /** @type {State} */
  const childState = {
    space,
    integration: integrationPoint(space, node.tagName, node.properties)
  }

  /** @type {Parse5Element} */
  const result = {
    nodeName: node.tagName,
    tagName: node.tagName,
    attrs,
    // @ts-expect-error: `parse5` types are wrong.
    namespaceURI: webNamespaces[space],
    childNodes: [],
    parentNode: null
  }
  result.childNodes = all(node.children, result, childState)
  patch(node, result)

  if (space === 'html' && node.tagName === 'template' && node.content) {
    // @ts-expect-error: `parse5` types are wrong.
    result.content = fragment(node.content, childState)
  }

  return result
}

/**
 * Get the kind of integration point an element is.
 *
 * @param {State['space']} space
 *   Space of the element.
 * @param {string} tagName
 *   Tag name of the element.
 * @param {Element['properties']} properties
 *   Properties of the element.
 * @returns {State['integration']}
 *   Kind of integration point, if any.
 */
function integrationPoint(space, tagName, properties) {
  if (space === 'svg' && htmlIntegrationPoints.has(tagName)) {
    return 'html'
  }

  if (space === 'mathml') {
    if (mathmlTextIntegrationPoints.has(tagName)) {
      return 'text'
    }

    if (tagName === 'annotation-xml') {
      return /^(?:application\/xhtml\+xml|text\/html)$/i.test(
        String(properties.encoding)
      )
        ? 'html'
        : 'annotation'
    }
  }
}

/**
 * Handle a property.
 *
 * @param {Schema} schema
 *   Current schema.
 * @param {string} prop
 *   Key.
 * @param {Array<number | string> | boolean | number | string | null | undefined} value
 *   hast property value.
 * @returns {Parse5Attribute | undefined}
 *   Field for runtime, optional.
 */
function createProperty(schema, prop, value) {
  const info = find(schema, prop)

  // Ignore `false`, nullish, `NaN`, and falsey boolean values.
  if (
    value === false ||
    value === null ||
    value === undefined ||
    (typeof value === 'number' && Number.isNaN(value)) ||
    (!value && info.boolean)
  ) {
    return
  }

  if (Array.isArray(value)) {
    // Accept `array`.
    // Most props are space-separated.
    value = info.commaSeparated ? commas(value) : spaces(value)
  }

  /** @type {Parse5Attribute} */
  const attribute = {
    name: info.attribute,
    value: value === true ? '' : String(value)
  }

  if (info.space && info.space !== 'html' && info.space !== 'svg') {
    const index = attribute.name.indexOf(':')

    if (index === -1) {
      attribute.prefix = ''
    } else {
      attribute.name = attribute.name.slice(index + 1)
      attribute.prefix = info.attribute.slice(0, index)
    }

    attribute.namespace = webNamespaces[info.space]
  }

  return attribute
}

/**
 * Transform all hast nodes.
 *
 * @param {Array<RootContent>} children
 *   List of children.
 * @param {Parse5Parent} parentNode
 *   `parse5` parent node.
 * @param {State} state
 *   Info passed around about the current state.
 * @returns {Array<Parse5Content>}
 *   Transformed children.
 */
function all(children, parentNode, state) {
  let index = -1
  /** @type {Array<Parse5Content>} */
  const results = []

  if (children) {
    while (++index < children.length) {
      const child = /** @type {Parse5Content} */ (one(children[index], state))

      child.parentNode = parentNode

      results.push(child)
    }
  }

  return results
}

/**
 * Add position info from `from` to `to`.
 *
 * @param {Nodes} from
 *   hast node.
 * @param {Parse5Nodes} to
 *   `parse5` node.
 * @returns {undefined}
 *   Nothing.
 */
function patch(from, to) {
  const {position} = from

  if (position && position.start && position.end) {
    assert(typeof position.start.offset === 'number')
    assert(typeof position.end.offset === 'number')

    to.sourceCodeLocation = {
      startLine: position.start.line,
      startCol: position.start.column,
      startOffset: position.start.offset,
      endLine: position.end.line,
      endCol: position.end.column,
      endOffset: position.end.offset
    }
  }
}
