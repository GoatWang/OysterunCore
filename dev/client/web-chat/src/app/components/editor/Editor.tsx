/* eslint-disable no-param-reassign */
import React, {
  ClipboardEventHandler,
  CompositionEventHandler,
  FormEventHandler,
  KeyboardEventHandler,
  Ref,
  ReactNode,
  forwardRef,
  useCallback,
  useState,
} from 'react';
import { Box, Scroll, Text } from 'folds';
import { Descendant, Editor, createEditor } from 'slate';
import {
  Slate,
  Editable,
  withReact,
  RenderLeafProps,
  RenderElementProps,
  RenderPlaceholderProps,
  ReactEditor,
} from 'slate-react';
import { withHistory } from 'slate-history';
import { BlockType } from './types';
import { RenderElement, RenderLeaf } from './Elements';
import { CustomElement } from './slate';
import * as css from './Editor.css';
import { AndroidDomSelectionGuard } from './AndroidDomSelectionGuard';
import { isFormattingKeyboardShortcut } from './keyboard';
import { withUriListPaste } from './uriListPaste';

export { AndroidDomSelectionGuard };

const initialValue: CustomElement[] = [
  {
    type: BlockType.Paragraph,
    children: [{ text: '' }],
  },
];

const withInline = (editor: Editor): Editor => {
  const { isInline } = editor;

  editor.isInline = (element) =>
    [BlockType.Mention, BlockType.Emoticon, BlockType.Link, BlockType.Command].includes(
      element.type
    ) || isInline(element);

  return editor;
};

const withVoid = (editor: Editor): Editor => {
  const { isVoid } = editor;

  editor.isVoid = (element) =>
    [BlockType.Mention, BlockType.Emoticon, BlockType.Command].includes(element.type) ||
    isVoid(element);

  return editor;
};

export const useEditor = (): Editor => {
  const [editor] = useState(() =>
    withInline(withVoid(withUriListPaste(withReact(withHistory(createEditor())))))
  );
  return editor;
};

export type EditorChangeHandler = (value: Descendant[]) => void;
type CustomEditorProps = {
  editableName?: string;
  enterKeyHint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send';
  top?: ReactNode;
  bottom?: ReactNode;
  before?: ReactNode;
  after?: ReactNode;
  centerOverlay?: ReactNode;
  editableDisabled?: boolean;
  maxHeight?: string;
  editor: Editor;
  placeholder?: string;
  onKeyDown?: KeyboardEventHandler;
  onKeyUp?: KeyboardEventHandler;
  onCompositionStart?: CompositionEventHandler<HTMLDivElement>;
  onCompositionUpdate?: CompositionEventHandler<HTMLDivElement>;
  onCompositionEnd?: CompositionEventHandler<HTMLDivElement>;
  onDOMBeforeInput?: (event: InputEvent) => void;
  onInput?: FormEventHandler<HTMLDivElement>;
  onChange?: EditorChangeHandler;
  onPaste?: ClipboardEventHandler;
  editableRef?: Ref<HTMLDivElement>;
};
export const CustomEditor = forwardRef<HTMLDivElement, CustomEditorProps>(
  (
    {
      editableName,
      enterKeyHint,
      top,
      bottom,
      before,
      after,
      centerOverlay,
      editableDisabled = false,
      maxHeight = '50vh',
      editor,
      placeholder,
      onKeyDown,
      onKeyUp,
      onCompositionStart,
      onCompositionUpdate,
      onCompositionEnd,
      onDOMBeforeInput,
      onInput,
      onChange,
      onPaste,
      editableRef,
    },
    ref
  ) => {
    const renderElement = useCallback(
      (props: RenderElementProps) => <RenderElement {...props} />,
      []
    );

    const renderLeaf = useCallback((props: RenderLeafProps) => <RenderLeaf {...props} />, []);

    const handleKeydown: KeyboardEventHandler = useCallback(
      (evt) => {
        onKeyDown?.(evt);
        if (
          !evt.defaultPrevented &&
          !evt.nativeEvent.isComposing &&
          !ReactEditor.isComposing(editor) &&
          isFormattingKeyboardShortcut(evt)
        ) {
          evt.preventDefault();
        }
      },
      [editor, onKeyDown]
    );

    const renderPlaceholder = useCallback(
      ({ attributes, children }: RenderPlaceholderProps) => (
        <span {...attributes} className={css.EditorPlaceholderContainer}>
          {/* Inner component to style the actual text position and appearance */}
          <Text as="span" className={css.EditorPlaceholderTextVisual} truncate>
            {children}
          </Text>
        </span>
      ),
      []
    );

    const editableEnterKeyHintProps = {
      enterKeyHint,
    } satisfies Pick<React.InputHTMLAttributes<HTMLInputElement>, 'enterKeyHint'>;

    return (
      <div className={css.Editor} ref={ref} data-oysterun-editor-frame="">
        <Slate editor={editor} initialValue={initialValue} onChange={onChange}>
          <AndroidDomSelectionGuard editor={editor} />
          {top}
          <Box alignItems="Start">
            {before && (
              <Box className={css.EditorOptions} alignItems="Center" gap="100" shrink="No">
                {before}
              </Box>
            )}
            <div className={css.EditorCenter}>
              <Scroll
                className={css.EditorTextareaScroll}
                data-oysterun-editor-scroll=""
                variant="SurfaceVariant"
                style={{
                  maxHeight,
                  visibility: centerOverlay ? 'hidden' : undefined,
                  pointerEvents: editableDisabled ? 'none' : undefined,
                }}
                size="300"
                visibility="Hover"
                hideTrack
              >
                <Editable
                  ref={editableRef}
                  {...editableEnterKeyHintProps}
                  data-editable-name={editableName}
                  className={css.EditorTextarea}
                  placeholder={placeholder}
                  readOnly={editableDisabled}
                  renderPlaceholder={renderPlaceholder}
                  renderElement={renderElement}
                  renderLeaf={renderLeaf}
                  onKeyDown={handleKeydown}
                  onKeyUp={onKeyUp}
                  onCompositionStart={onCompositionStart}
                  onCompositionUpdate={onCompositionUpdate}
                  onCompositionEnd={onCompositionEnd}
                  onDOMBeforeInput={onDOMBeforeInput}
                  onInput={onInput}
                  onPaste={onPaste}
                />
              </Scroll>
              {centerOverlay && <div className={css.EditorCenterOverlay}>{centerOverlay}</div>}
            </div>
            {after && (
              <Box className={css.EditorOptions} alignItems="Center" gap="100" shrink="No">
                {after}
              </Box>
            )}
          </Box>
          {bottom}
        </Slate>
      </div>
    );
  }
);
