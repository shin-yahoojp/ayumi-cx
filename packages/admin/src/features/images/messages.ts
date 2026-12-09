import { defineMessages } from '../../i18n/index.js'

export const imageMessages = defineMessages({
  en: {
    navImages: 'Images',
    title: 'Images',
    description: 'Pictures for your messages. Upload them here, then insert them into the HTML of a message.',

    usage:
      '{count} of {maxCount} files and {used} of {total} in use. One file can be up to {file} and {side} pixels on each side. PNG, JPEG, GIF and WebP files are accepted.',
    sizeBytes: '{value} bytes',
    sizeKib: '{value} KiB',
    sizeMib: '{value} MiB',

    uploadLabel: 'Upload images',
    uploadHint: 'Choose one or more files. They are sent one after another.',
    uploadOff: 'Uploading images is turned off in this environment.',
    publicNotice:
      'Anyone who knows the address of an uploaded image can see it from the moment it is saved, even if no message uses it.',
    locationNotice:
      'Files that contain location (GPS) data are refused. Other information in the file, such as the camera model or the date a photo was taken, is not removed and becomes visible to anyone who has the image.',
    uploading: 'Uploading {name}…',
    uploaded: '{name}: uploaded.',
    alreadyUploaded: '{name}: the same image is already uploaded.',
    uploadFailed: '{name}: {reason}',
    uploadResults: 'Upload results',

    problem_too_large: 'the file is larger than {file}.',
    problem_unsupported_type: 'only PNG, JPEG, GIF and WebP files can be uploaded.',
    problem_malformed: 'the file could not be read as an image.',
    problem_dimensions:
      'the picture is too big: at most {side} pixels on each side and {pixels} pixels in all.',
    problem_location:
      'the file contains location (GPS) data. Save a copy without the location and upload that copy.',
    error_limit_exceeded:
      'the number of images or their total size has reached the limit of this environment. Delete images that are no longer used.',
    error_upload_in_use:
      'this image was deleted while messages still used it. Remove it from those messages before uploading it again.',
    error_busy: 'the image is still being processed. Try again in a moment.',

    columnPreview: 'Preview',
    columnName: 'Name',
    columnSize: 'Size',
    columnFile: 'File size',
    columnUploaded: 'Uploaded',
    columnActions: 'Actions',
    sizeValue: '{type}, {width} × {height} pixels',
    notReady: 'Processing has not finished',
    rowActions: 'Actions for {name}',
    copyAddress: 'Copy address',
    addressCopied: 'Address copied.',
    copyFailed: 'The address could not be copied. Select it in the HTML instead.',
    emptyTitle: 'No images yet',
    emptyBody: 'Upload an image to use it in a message.',

    deleteAction: 'Delete',
    deleteTitle: 'Delete {name}?',
    deleteConsequence:
      'This cannot be undone. Copies on their way to visitors can remain for up to a day, and browsers that already showed the image can keep it for up to a year.',
    deleted: 'Image deleted.',
    inUseTitle: '{name} is used by messages',
    inUseBody: 'Remove the image from these messages, then delete it:',
    forceAction: 'Delete anyway',
    forceTitle: 'Delete {name} although messages use it?',
    forceConsequence:
      'The picture disappears from the messages of these campaigns. The campaigns keep running. You may be asked for your password again.',
    closeAction: 'Close',

    insertImage: 'Insert image',
    pickerTitle: 'Insert an image',
    pickerDescription: 'Choose an image. Its tag goes where the cursor is in the HTML.',
    pickerList: 'Uploaded images',
    pickerEmpty: 'No images yet. Upload one here or on the Images page.',
    pickerChoose: 'Insert {name}',
    altLabel: 'Text that describes the image (alt)',
    altHint: 'Read aloud for people who cannot see the picture. Leave it empty for a decorative picture.',
    alt_too_long: 'Use at most {max} characters.',
    alt_placeholder: 'This text cannot contain {{.',
    alt_control: 'This text cannot contain control characters.',
    inserted: 'Image inserted into the HTML.',
    insertFailed: 'The image was not inserted because the HTML would become too long.',
    deviceNote:
      'On a web page, the image shows only if the page allows images from this Ayumi address (img-src in its Content-Security-Policy).',
  },
  ja: {
    navImages: '画像',
    title: '画像',
    description: 'お知らせに使う画像です。ここでアップロードしてから、お知らせの HTML に入れます。',

    usage:
      '{maxCount} 個のうち {count} 個、{total} のうち {used} を使っています。1 ファイルは {file} まで、縦と横はそれぞれ {side} ピクセルまでです。使える形式は PNG、JPEG、GIF、WebP です。',
    sizeBytes: '{value} バイト',
    sizeKib: '{value} KiB',
    sizeMib: '{value} MiB',

    uploadLabel: '画像をアップロード',
    uploadHint: 'ファイルは複数選べます。1 つずつ順に送ります。',
    uploadOff: 'この環境では、画像をアップロードできないように設定されています。',
    publicNotice:
      'アップロードした画像は、保存した時点から、アドレスを知っている人なら誰でも見られます。お知らせで使っていなくても同じです。',
    locationNotice:
      '位置情報(GPS)が入っているファイルは受け付けません。カメラの機種や撮影した日時など、それ以外の情報はファイルから消さないので、画像を手に入れた人なら誰でも読めます。',
    uploading: '{name} をアップロードしています…',
    uploaded: '{name}: アップロードしました。',
    alreadyUploaded: '{name}: 同じ画像がすでにアップロードされています。',
    uploadFailed: '{name}: {reason}',
    uploadResults: 'アップロードの結果',

    problem_too_large: 'ファイルが {file} より大きいです。',
    problem_unsupported_type: 'アップロードできるのは PNG、JPEG、GIF、WebP のファイルだけです。',
    problem_malformed: 'ファイルを画像として読み取れませんでした。',
    problem_dimensions:
      '画像が大きすぎます。縦と横はそれぞれ {side} ピクセルまで、縦×横で {pixels} ピクセルまでです。',
    problem_location:
      'ファイルに位置情報(GPS)が入っています。位置情報を外したコピーを保存して、そのコピーをアップロードしてください。',
    error_limit_exceeded:
      'この環境の画像の数か、合計の大きさが上限に達しています。使っていない画像を削除してください。',
    error_upload_in_use:
      'この画像は、お知らせで使われている最中に削除されました。もう一度アップロードする前に、そのお知らせから画像を外してください。',
    error_busy: '画像の処理がまだ終わっていません。少し待ってからもう一度試してください。',

    columnPreview: '見た目',
    columnName: '名前',
    columnSize: '形式と縦横',
    columnFile: 'ファイルの大きさ',
    columnUploaded: 'アップロード',
    columnActions: '操作',
    sizeValue: '{type}、{width} × {height} ピクセル',
    notReady: '処理が終わっていません',
    rowActions: '{name} の操作',
    copyAddress: 'アドレスをコピー',
    addressCopied: 'アドレスをコピーしました。',
    copyFailed: 'アドレスをコピーできませんでした。HTML の中から選んでコピーしてください。',
    emptyTitle: 'まだ画像はありません',
    emptyBody: '画像をアップロードすると、お知らせの中で使えます。',

    deleteAction: '削除',
    deleteTitle: '{name} を削除しますか?',
    deleteConsequence:
      '削除すると元に戻せません。配信の途中にある写しは最長 1 日、すでに画像を表示したブラウザーには最長 1 年残ることがあります。',
    deleted: '画像を削除しました。',
    inUseTitle: '{name} はお知らせで使われています',
    inUseBody: '次のお知らせから画像を外してから削除してください。',
    forceAction: 'それでも削除する',
    forceTitle: 'お知らせで使われている {name} を削除しますか?',
    forceConsequence:
      'これらのお知らせのメッセージから画像が消えます。お知らせは止まらずに続きます。パスワードをもう一度入力するよう求められることがあります。',
    closeAction: '閉じる',

    insertImage: '画像を入れる',
    pickerTitle: '画像を入れる',
    pickerDescription: '画像を選ぶと、HTML のカーソルの位置に画像のタグが入ります。',
    pickerList: 'アップロードした画像',
    pickerEmpty: 'まだ画像がありません。ここか「画像」の画面でアップロードしてください。',
    pickerChoose: '{name} を入れる',
    altLabel: '画像の説明の文(alt)',
    altHint: '画像が見えない人のために読み上げられます。飾りの画像なら空のままにします。',
    alt_too_long: '{max} 文字までにしてください。',
    alt_placeholder: 'この文には {{ を使えません。',
    alt_control: 'この文には制御文字を使えません。',
    inserted: 'HTML に画像を入れました。',
    insertFailed: 'HTML が長くなりすぎるため、画像を入れませんでした。',
    deviceNote:
      'Web のページでは、そのページがこの Ayumi のアドレスからの画像を許している(Content-Security-Policy の img-src)ときだけ画像が出ます。',
  },
})

export type ImageText = { readonly [K in keyof (typeof imageMessages)['en']]: string }
