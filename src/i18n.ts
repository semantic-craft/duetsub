export const UI_LANGUAGE_STORAGE_KEY = 'duetsub:ui-language';

export const UI_LANGUAGES = ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko'] as const;

export type UiLanguage = (typeof UI_LANGUAGES)[number];

export interface UiLanguageStoragePort {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const ZH_HANT_MESSAGES = {
  'options.title': 'DuetSub 設定',
  'options.heading': 'DuetSub 設定',
  'options.intro': '字幕只會傳送到你在此設定並授權的端點。',
  'options.interfaceLanguage': '介面語言',
  'options.officialHeading': '官方字幕語言',
  'options.loadingPreference': '正在讀取本機偏好…',
  'options.officialHelp':
    '可從建議清單選擇，也可手動輸入 BCP-47 語言代碼。這是全局偏好；實際可用性仍由播放中的當前節目決定。儲存後請刷新播放頁，也可在播放器內用「語言」按鈕選擇當前節目提供的語言。',
  'options.topSubtitle': '上方字幕',
  'options.bottomSubtitle': '下方字幕',
  'options.customLanguagePlaceholder': '例如：is、uk、yue-Hant',
  'options.savePair': '儲存字幕語言',
  'options.resetPair': '恢復英文在上、繁體中文在下',
  'options.provider': '供應商',
  'options.qwenChina': '千問（阿里雲百煉·中國區）',
  'options.qwenSingapore': '千問（阿里雲百煉·新加坡區）',
  'options.doubaoChina': '豆包（火山方舟·中國區）',
  'options.openAiCompatible': 'OpenAI 兼容',
  'options.localOpenAiCompatible': '本地 OpenAI 兼容',
  'options.workspaceId': '百煉 Workspace ID',
  'options.workspaceHelp':
    '只需填寫 ws-…；DuetSub 會按所選地域自動建立 Responses API 位址。',
  'options.webSearch': '允許千問按需聯網搜尋',
  'options.webSearchHelp':
    '使用 Responses API 的 web_search 工具，推理保持完全關閉；模型自行決定是否搜尋，可能增加延遲與費用，預設關閉。',
  'options.baseUrl': 'Base URL',
  'options.apiKey': 'API key',
  'options.model': '模型',
  'options.modelOptional': '模型（可選或手動輸入）',
  'options.fallbackTarget':
    '翻譯 fallback 目標：繁體中文 / 英文（與手動官方語言對分離）',
  'options.save': '儲存',
  'options.test': '測試連線',
  'options.notTested': '尚未測試',
  'options.resetSuccess': '官方語言偏好已恢復預設值',
  'options.permissionDenied': '未授權此翻譯端點',
  'options.testing': '測試中…',
  'options.saved': '設定已儲存；API key 保持遮蔽',
  'options.languageSaved': '介面語言已更新',
  'options.pairSaved': '官方字幕語言已儲存',
  'options.invalidPair': '請選擇兩種不同且有效的字幕語言',
  'options.otherLanguage': '其他語言…',
  'options.pair': '{topName}（{topCode}）在上，{bottomName}（{bottomCode}）在下{suffix}',
  'options.memoryDefault': '（記憶體預設）',
  'validation.modelRequired': '請填寫模型名稱',
  'validation.workspaceInvalid': '請填寫有效的百煉 Workspace ID',
  'validation.baseUrlInvalid': 'Base URL 無效',
  'validation.credentialsInUrl': 'Base URL 不得包含憑據',
  'validation.queryInUrl': 'Base URL 不得包含查詢或片段',
  'validation.cloudRequiresHttps':
    '雲端服務必須使用 HTTPS；HTTP 僅限本機 loopback',
  'validation.localRequiresLoopback':
    '本地服務必須使用 localhost 或 loopback 位址',
  'validation.cloudRequiresKey': '雲端服務需要 API key',
  'connection.success': '連線成功',
  'connection.failedHttp': '連線失敗（HTTP {status}）',
  'connection.failedNetwork': '連線失敗（網路或 CORS）',
  'toggle.aria': '切換 DuetSub 雙字幕',
  'toggle.language': '選項',
  'toggle.languageTitle': '字幕選項',
  'toggle.languageAria': '打開 DuetSub 字幕選項',
  'toggle.top': '上方字幕',
  'toggle.bottom': '下方字幕',
  'toggle.swap': '交換上下',
  'toggle.reloadOfficial': '重新載入官方字幕',
  'toggle.retranslate': '用 AI 重譯下方字幕',
  'toggle.pip': '畫中畫',
  'toggle.pipExit': '退出畫中畫',
  'pip.prompt': '開啟畫中畫提示',
  'pip.action': '點擊開啟畫中畫 · 開啟後自動返回寫程式',
  'pip.dismiss': '關閉提示',
  'toggle.openSettings': '打開設定',
  'toggle.noOfficialSubtitles': '尚未讀取官方字幕',
  'toggle.preferenceUnavailable': '目前偏好在本節目不可用',
  'pair.label': '官方{top} + 官方{bottom}',
  'status.readyDefault': '官方英文 + 官方繁中 · 100%',
  'status.disabledFakeNotLoaded': '關閉 · 尚未載入假軌',
  'status.disabledOfficialNotLoaded': '關閉 · 尚未載入官方軌',
  'status.noRetranslate': '目前無法以上方字幕重譯下方字幕',
  'status.retranslating': '正在用 AI 重譯下方字幕…',
  'status.waitingContent': '開啟 · 等待可驗證的 {site} 內容身份',
  'status.contentChanged': '開啟 · {site} 內容已切換',
  'status.disabledLoadFake': '關閉 · 點擊即可載入假軌',
  'status.disabledLoadOfficial': '關閉 · 點擊即可載入官方軌',
  'status.enumerating': '開啟 · 枚舉 {site} 字幕軌…',
  'status.readingOfficial': '正在讀取當前節目的官方字幕…',
  'status.waitingFakeMain': '開啟 · 等待 MAIN 假軌',
  'status.switchingPair': '正在切換為 {pair}…',
  'status.savePairFailed': '無法在本機儲存官方語言偏好',
  'status.disabledSelectedPair': '關閉 · 已選擇 {pair}',
  'status.acquiringPair': '正在取得 {pair}…',
  'status.acquiringTopForAi': '正在取得 AI 重譯所需的上方官方字幕…',
  'status.topReadyForAi': '上方官方字幕已就緒 · 可用 AI 重譯下方字幕',
  'status.pairReady': '{pair} · 100%',
  'status.pairAligned': '{pair} 對齊 · 100%',
  'status.disabledReloadCleared': '關閉 · 已清除本輪官方字幕',
  'status.reloadingPair': '正在重新載入 {pair}…',
  'status.selectedPairFailed': '無法可靠取得並恢復所選官方字幕',
  'status.noEnglishChinese': '開啟 · 沒有可用的英文或中文來源',
  'status.acquiringOfficial': '開啟 · 正在取得官方字幕…',
  'status.maxOpenccReady': '官方英文主軌 + OpenCC 繁中對齊 · 100%',
  'status.maxOfficialReady': '官方英文主軌 + 官方繁中對齊 · 100%',
  'status.openccReady': '官方簡中 + OpenCC 繁中 · 100%',
  'status.englishChineseReady': '英文 + 繁中 · 100%',
  'status.officialMtReady': '官方字幕 + MT · 100%',
  'status.officialTranslating': '官方字幕已顯示 · 翻譯中…',
  'status.playbackReset': '開啟 · {site} 播放狀態已重設',
  'status.adPaused': '開啟 · 廣告期間暫停顯示',
  'status.waitingClock': '開啟 · 等待可靠的節目時鐘',
  'status.fakeTracksReceived': '開啟 · 已收到 {count} 條假軌',
  'status.fakeDataReady': '假資料：{pair} · 100%',
  'status.waitingFakePair': '開啟 · 等待完整的 {pair} 假軌',
  'status.seekingPaused': '開啟 · 拖動中暫停顯示',
  'status.notAcquired': '開啟 · 尚未取得雙軌',
  'status.videoClockReplaced': '開啟 · {site} video 時鐘已替換',
  'status.configureTranslation':
    '官方字幕照常顯示 · 請到設定頁配置翻譯服務',
  'status.authorizeTranslation':
    '官方字幕照常顯示 · 請到設定頁授權翻譯端點',
  'status.mtTranslating': '官方字幕 + MT · 翻譯中…',
  'status.partialTranslationFailed': '官方字幕照常顯示 · 部分翻譯失敗',
  'status.youtubeEnableCaptions':
    '開啟 · 請先手動開啟一次 YouTube 字幕，再重試 DuetSub',
  'status.acquisitionFailed': '開啟 · 無法可靠取得並恢復雙軌',
  'status.noOfficialCaptions': '當前節目沒有可驗證的官方字幕',
  'status.available': '可選：{labels}',
  'status.sameLanguage': '上下字幕不能選擇相同語言',
  'status.topMissing': '當前節目沒有官方{language}字幕',
  'status.bottomMissing': '當前節目沒有官方{language}字幕',
  'status.bothMissing': '當前節目沒有{pair}',
  'status.ambiguousLanguage': '當前節目的官方字幕語言無法可靠判定',
  'source.official': '官方{language}',
  'source.asr': 'ASR {language}',
  'source.platformMt': '平台 MT {language}',
  'language.english': '英文',
  'language.traditionalChinese': '繁中',
} as const;

export type UiMessageKey = keyof typeof ZH_HANT_MESSAGES;

const ZH_HANS_MESSAGES: Record<UiMessageKey, string> = {
  'options.title': 'DuetSub 设置',
  'options.heading': 'DuetSub 设置',
  'options.intro': '字幕只会发送到你在此设置并授权的端点。',
  'options.interfaceLanguage': '界面语言',
  'options.officialHeading': '官方字幕语言',
  'options.loadingPreference': '正在读取本地偏好…',
  'options.officialHelp':
    '可从建议列表选择，也可手动输入 BCP-47 语言代码。这是全局偏好；实际可用性仍由播放中的当前节目决定。保存后请刷新播放页，也可在播放器内用“语言”按钮选择当前节目提供的语言。',
  'options.topSubtitle': '上方字幕',
  'options.bottomSubtitle': '下方字幕',
  'options.customLanguagePlaceholder': '例如：is、uk、yue-Hant',
  'options.savePair': '保存字幕语言',
  'options.resetPair': '恢复英文在上、繁体中文在下',
  'options.provider': '供应商',
  'options.qwenChina': '千问（阿里云百炼·中国区）',
  'options.qwenSingapore': '千问（阿里云百炼·新加坡区）',
  'options.doubaoChina': '豆包（火山方舟·中国区）',
  'options.openAiCompatible': 'OpenAI 兼容',
  'options.localOpenAiCompatible': '本地 OpenAI 兼容',
  'options.workspaceId': '百炼 Workspace ID',
  'options.workspaceHelp':
    '只需填写 ws-…；DuetSub 会按所选地域自动建立 Responses API 地址。',
  'options.webSearch': '允许千问按需联网搜索',
  'options.webSearchHelp':
    '使用 Responses API 的 web_search 工具，推理保持完全关闭；模型自行决定是否搜索，可能增加延迟与费用，默认关闭。',
  'options.baseUrl': 'Base URL',
  'options.apiKey': 'API key',
  'options.model': '模型',
  'options.modelOptional': '模型（可选或手动输入）',
  'options.fallbackTarget':
    '翻译 fallback 目标：繁体中文 / 英文（与手动官方语言对分离）',
  'options.save': '保存',
  'options.test': '测试连接',
  'options.notTested': '尚未测试',
  'options.resetSuccess': '官方语言偏好已恢复默认值',
  'options.permissionDenied': '未授权此翻译端点',
  'options.testing': '测试中…',
  'options.saved': '设置已保存；API key 保持遮蔽',
  'options.languageSaved': '界面语言已更新',
  'options.pairSaved': '官方字幕语言已保存',
  'options.invalidPair': '请选择两种不同且有效的字幕语言',
  'options.otherLanguage': '其他语言…',
  'options.pair': '{topName}（{topCode}）在上，{bottomName}（{bottomCode}）在下{suffix}',
  'options.memoryDefault': '（内置默认）',
  'validation.modelRequired': '请填写模型名称',
  'validation.workspaceInvalid': '请填写有效的百炼 Workspace ID',
  'validation.baseUrlInvalid': 'Base URL 无效',
  'validation.credentialsInUrl': 'Base URL 不得包含凭据',
  'validation.queryInUrl': 'Base URL 不得包含查询或片段',
  'validation.cloudRequiresHttps':
    '云端服务必须使用 HTTPS；HTTP 仅限本地 loopback',
  'validation.localRequiresLoopback':
    '本地服务必须使用 localhost 或 loopback 地址',
  'validation.cloudRequiresKey': '云端服务需要 API key',
  'connection.success': '连接成功',
  'connection.failedHttp': '连接失败（HTTP {status}）',
  'connection.failedNetwork': '连接失败（网络或 CORS）',
  'toggle.aria': '切换 DuetSub 双字幕',
  'toggle.language': '选项',
  'toggle.languageTitle': '字幕选项',
  'toggle.languageAria': '打开 DuetSub 字幕选项',
  'toggle.top': '上方字幕',
  'toggle.bottom': '下方字幕',
  'toggle.swap': '交换上下',
  'toggle.reloadOfficial': '重新加载官方字幕',
  'toggle.retranslate': '用 AI 重译下方字幕',
  'toggle.pip': '画中画',
  'toggle.pipExit': '退出画中画',
  'pip.prompt': '开启画中画提示',
  'pip.action': '点击开启画中画 · 开启后自动返回写代码',
  'pip.dismiss': '关闭提示',
  'toggle.openSettings': '打开设置',
  'toggle.noOfficialSubtitles': '尚未读取官方字幕',
  'toggle.preferenceUnavailable': '当前偏好在本节目不可用',
  'pair.label': '官方{top} + 官方{bottom}',
  'status.readyDefault': '官方英文 + 官方繁中 · 100%',
  'status.disabledFakeNotLoaded': '关闭 · 尚未加载假轨',
  'status.disabledOfficialNotLoaded': '关闭 · 尚未加载官方轨',
  'status.noRetranslate': '当前无法以上方字幕重译下方字幕',
  'status.retranslating': '正在用 AI 重译下方字幕…',
  'status.waitingContent': '开启 · 等待可验证的 {site} 内容身份',
  'status.contentChanged': '开启 · {site} 内容已切换',
  'status.disabledLoadFake': '关闭 · 点击即可加载假轨',
  'status.disabledLoadOfficial': '关闭 · 点击即可加载官方轨',
  'status.enumerating': '开启 · 枚举 {site} 字幕轨…',
  'status.readingOfficial': '正在读取当前节目的官方字幕…',
  'status.waitingFakeMain': '开启 · 等待 MAIN 假轨',
  'status.switchingPair': '正在切换为 {pair}…',
  'status.savePairFailed': '无法在本地保存官方语言偏好',
  'status.disabledSelectedPair': '关闭 · 已选择 {pair}',
  'status.acquiringPair': '正在获取 {pair}…',
  'status.acquiringTopForAi': '正在获取 AI 重译所需的上方官方字幕…',
  'status.topReadyForAi': '上方官方字幕已就绪 · 可用 AI 重译下方字幕',
  'status.pairReady': '{pair} · 100%',
  'status.pairAligned': '{pair} 对齐 · 100%',
  'status.disabledReloadCleared': '关闭 · 已清除本轮官方字幕',
  'status.reloadingPair': '正在重新加载 {pair}…',
  'status.selectedPairFailed': '无法可靠获取并恢复所选官方字幕',
  'status.noEnglishChinese': '开启 · 没有可用的英文或中文来源',
  'status.acquiringOfficial': '开启 · 正在获取官方字幕…',
  'status.maxOpenccReady': '官方英文主轨 + OpenCC 繁中对齐 · 100%',
  'status.maxOfficialReady': '官方英文主轨 + 官方繁中对齐 · 100%',
  'status.openccReady': '官方简中 + OpenCC 繁中 · 100%',
  'status.englishChineseReady': '英文 + 繁中 · 100%',
  'status.officialMtReady': '官方字幕 + MT · 100%',
  'status.officialTranslating': '官方字幕已显示 · 翻译中…',
  'status.playbackReset': '开启 · {site} 播放状态已重置',
  'status.adPaused': '开启 · 广告期间暂停显示',
  'status.waitingClock': '开启 · 等待可靠的节目时钟',
  'status.fakeTracksReceived': '开启 · 已收到 {count} 条假轨',
  'status.fakeDataReady': '假数据：{pair} · 100%',
  'status.waitingFakePair': '开启 · 等待完整的 {pair} 假轨',
  'status.seekingPaused': '开启 · 拖动中暂停显示',
  'status.notAcquired': '开启 · 尚未获取双轨',
  'status.videoClockReplaced': '开启 · {site} video 时钟已替换',
  'status.configureTranslation':
    '官方字幕照常显示 · 请到设置页配置翻译服务',
  'status.authorizeTranslation':
    '官方字幕照常显示 · 请到设置页授权翻译端点',
  'status.mtTranslating': '官方字幕 + MT · 翻译中…',
  'status.partialTranslationFailed': '官方字幕照常显示 · 部分翻译失败',
  'status.youtubeEnableCaptions':
    '开启 · 请先手动开启一次 YouTube 字幕，再重试 DuetSub',
  'status.acquisitionFailed': '开启 · 无法可靠获取并恢复双轨',
  'status.noOfficialCaptions': '当前节目没有可验证的官方字幕',
  'status.available': '可选：{labels}',
  'status.sameLanguage': '上下字幕不能选择相同语言',
  'status.topMissing': '当前节目没有官方{language}字幕',
  'status.bottomMissing': '当前节目没有官方{language}字幕',
  'status.bothMissing': '当前节目没有{pair}',
  'status.ambiguousLanguage': '当前节目的官方字幕语言无法可靠判定',
  'source.official': '官方{language}',
  'source.asr': 'ASR {language}',
  'source.platformMt': '平台 MT {language}',
  'language.english': '英文',
  'language.traditionalChinese': '繁中',
};

const EN_MESSAGES: Record<UiMessageKey, string> = {
  'options.title': 'DuetSub Settings',
  'options.heading': 'DuetSub Settings',
  'options.intro':
    'Subtitles are sent only to the endpoint you configure and authorize here.',
  'options.interfaceLanguage': 'Interface language',
  'options.officialHeading': 'Official subtitle languages',
  'options.loadingPreference': 'Loading local preference…',
  'options.officialHelp':
    'Choose from the suggestions or enter a BCP-47 language tag. This is a global preference; availability still depends on the current title. Refresh the player after saving, or use its Language button to choose from the current title.',
  'options.topSubtitle': 'Top subtitle',
  'options.bottomSubtitle': 'Bottom subtitle',
  'options.customLanguagePlaceholder': 'For example: is, uk, yue-Hant',
  'options.savePair': 'Save subtitle languages',
  'options.resetPair':
    'Restore English on top and Traditional Chinese on bottom',
  'options.provider': 'Provider',
  'options.qwenChina': 'Qwen (Alibaba Cloud Model Studio · China)',
  'options.qwenSingapore':
    'Qwen (Alibaba Cloud Model Studio · Singapore)',
  'options.doubaoChina': 'Doubao (Volcengine Ark · China)',
  'options.openAiCompatible': 'OpenAI-compatible',
  'options.localOpenAiCompatible': 'Local OpenAI-compatible',
  'options.workspaceId': 'Model Studio Workspace ID',
  'options.workspaceHelp':
    'Enter only ws-…; DuetSub builds the Responses API URL for the selected region.',
  'options.webSearch': 'Allow Qwen to search the web when needed',
  'options.webSearchHelp':
    'Uses the Responses API web_search tool while keeping reasoning fully disabled. The model decides whether to search; this may add latency and cost. Off by default.',
  'options.baseUrl': 'Base URL',
  'options.apiKey': 'API key',
  'options.model': 'Model',
  'options.modelOptional': 'Model (choose or enter manually)',
  'options.fallbackTarget':
    'Translation fallback targets: Traditional Chinese / English (separate from the manually selected official pair)',
  'options.save': 'Save',
  'options.test': 'Test connection',
  'options.notTested': 'Not tested',
  'options.resetSuccess': 'Official language preference restored to default',
  'options.permissionDenied': 'This translation endpoint is not authorized',
  'options.testing': 'Testing…',
  'options.saved': 'Settings saved; the API key remains masked',
  'options.languageSaved': 'Interface language updated',
  'options.pairSaved': 'Official subtitle languages saved',
  'options.invalidPair':
    'Choose two different, valid subtitle languages',
  'options.otherLanguage': 'Other language…',
  'options.pair': '{topName} ({topCode}) on top, {bottomName} ({bottomCode}) on bottom{suffix}',
  'options.memoryDefault': ' (built-in default)',
  'validation.modelRequired': 'Enter a model name',
  'validation.workspaceInvalid': 'Enter a valid Model Studio workspace ID',
  'validation.baseUrlInvalid': 'Base URL is invalid',
  'validation.credentialsInUrl': 'Base URL must not contain credentials',
  'validation.queryInUrl': 'Base URL must not contain a query or fragment',
  'validation.cloudRequiresHttps':
    'Cloud services must use HTTPS; HTTP is limited to local loopback',
  'validation.localRequiresLoopback':
    'Local services must use localhost or a loopback address',
  'validation.cloudRequiresKey': 'Cloud services require an API key',
  'connection.success': 'Connection successful',
  'connection.failedHttp': 'Connection failed (HTTP {status})',
  'connection.failedNetwork': 'Connection failed (network or CORS)',
  'toggle.aria': 'Toggle DuetSub bilingual subtitles',
  'toggle.language': 'Options',
  'toggle.languageTitle': 'Subtitle options',
  'toggle.languageAria': 'Open DuetSub subtitle options',
  'toggle.top': 'Top subtitle',
  'toggle.bottom': 'Bottom subtitle',
  'toggle.swap': 'Swap top and bottom',
  'toggle.reloadOfficial': 'Reload official subtitles',
  'toggle.retranslate': 'Use AI to retranslate bottom subtitles',
  'toggle.pip': 'Picture-in-Picture',
  'toggle.pipExit': 'Exit Picture-in-Picture',
  'pip.prompt': 'Picture-in-Picture prompt',
  'pip.action': 'Start Picture-in-Picture and return to coding',
  'pip.dismiss': 'Dismiss prompt',
  'toggle.openSettings': 'Open settings',
  'toggle.noOfficialSubtitles': 'Official subtitles not loaded yet',
  'toggle.preferenceUnavailable':
    'The preferred pair is unavailable for this title',
  'pair.label': 'Official {top} + official {bottom}',
  'status.readyDefault':
    'Official English + official Traditional Chinese · 100%',
  'status.disabledFakeNotLoaded': 'Off · fake tracks not loaded',
  'status.disabledOfficialNotLoaded': 'Off · official tracks not loaded',
  'status.noRetranslate':
    'The bottom subtitles cannot be retranslated from the top subtitles',
  'status.retranslating': 'Using AI to retranslate bottom subtitles…',
  'status.waitingContent': 'On · waiting for a verified {site} title',
  'status.contentChanged': 'On · {site} title changed',
  'status.disabledLoadFake': 'Off · click to load fake tracks',
  'status.disabledLoadOfficial': 'Off · click to load official tracks',
  'status.enumerating': 'On · finding {site} subtitle tracks…',
  'status.readingOfficial': 'Reading official subtitles for this title…',
  'status.waitingFakeMain': 'On · waiting for MAIN fake tracks',
  'status.switchingPair': 'Switching to {pair}…',
  'status.savePairFailed':
    'Could not save the official language preference locally',
  'status.disabledSelectedPair': 'Off · selected {pair}',
  'status.acquiringPair': 'Getting {pair}…',
  'status.acquiringTopForAi':
    'Getting the official top subtitles for AI retranslation…',
  'status.topReadyForAi':
    'Official top subtitles ready · use AI to retranslate the bottom',
  'status.pairReady': '{pair} · 100%',
  'status.pairAligned': '{pair} aligned · 100%',
  'status.disabledReloadCleared':
    'Off · cleared official subtitles for this attempt',
  'status.reloadingPair': 'Reloading {pair}…',
  'status.selectedPairFailed':
    'Could not reliably acquire and restore the selected official subtitles',
  'status.noEnglishChinese':
    'On · no English or Chinese source is available',
  'status.acquiringOfficial': 'On · getting official subtitles…',
  'status.maxOpenccReady':
    'Official English primary + OpenCC Traditional Chinese alignment · 100%',
  'status.maxOfficialReady':
    'Official English primary + official Traditional Chinese alignment · 100%',
  'status.openccReady':
    'Official Simplified Chinese + OpenCC Traditional Chinese · 100%',
  'status.englishChineseReady': 'English + Traditional Chinese · 100%',
  'status.officialMtReady': 'Official subtitles + MT · 100%',
  'status.officialTranslating':
    'Official subtitles displayed · translating…',
  'status.playbackReset': 'On · {site} playback state reset',
  'status.adPaused': 'On · hidden during the ad',
  'status.waitingClock': 'On · waiting for a reliable program clock',
  'status.fakeTracksReceived': 'On · received {count} fake tracks',
  'status.fakeDataReady': 'Fake data: {pair} · 100%',
  'status.waitingFakePair': 'On · waiting for complete fake {pair} tracks',
  'status.seekingPaused': 'On · hidden while seeking',
  'status.notAcquired': 'On · two tracks not acquired yet',
  'status.videoClockReplaced': 'On · {site} video clock replaced',
  'status.configureTranslation':
    'Official subtitles remain visible · configure a translation service in settings',
  'status.authorizeTranslation':
    'Official subtitles remain visible · authorize the translation endpoint in settings',
  'status.mtTranslating': 'Official subtitles + MT · translating…',
  'status.partialTranslationFailed':
    'Official subtitles remain visible · some translations failed',
  'status.youtubeEnableCaptions':
    'On · enable YouTube captions once, then retry DuetSub',
  'status.acquisitionFailed':
    'On · could not reliably acquire and restore both tracks',
  'status.noOfficialCaptions':
    'No verifiable official subtitles for this title',
  'status.available': 'Available: {labels}',
  'status.sameLanguage':
    'Top and bottom subtitles cannot use the same language',
  'status.topMissing':
    'This title has no official {language} subtitle for the top line',
  'status.bottomMissing':
    'This title has no official {language} subtitle for the bottom line',
  'status.bothMissing': 'This title does not have {pair}',
  'status.ambiguousLanguage':
    'The official subtitle language for this title is ambiguous',
  'source.official': 'Official {language}',
  'source.asr': 'ASR {language}',
  'source.platformMt': 'Platform MT {language}',
  'language.english': 'English',
  'language.traditionalChinese': 'Traditional Chinese',
};

const JA_MESSAGES: Record<UiMessageKey, string> = {
  'options.title': 'DuetSub の設定',
  'options.heading': 'DuetSub の設定',
  'options.intro': '字幕の送信先は、ここで設定してアクセスを許可したエンドポイントに限られます。',
  'options.interfaceLanguage': '表示言語',
  'options.officialHeading': '公式字幕の言語',
  'options.loadingPreference': '保存した設定を読み込んでいます…',
  'options.officialHelp':
    '候補から選ぶか、BCP-47 言語タグを入力してください。この設定はすべての作品に適用されますが、利用できる字幕は作品によって異なります。保存後は再生ページを再読み込みしてください。プレーヤーの「字幕オプション」からも、作品ごとに言語を選べます。',
  'options.topSubtitle': '上段の字幕',
  'options.bottomSubtitle': '下段の字幕',
  'options.customLanguagePlaceholder': '例：is、uk、yue-Hant',
  'options.savePair': '字幕言語を保存',
  'options.resetPair': '上段を英語、下段を日本語に戻す',
  'options.provider': 'プロバイダー',
  'options.qwenChina': 'Qwen（Alibaba Cloud Model Studio・中国）',
  'options.qwenSingapore': 'Qwen（Alibaba Cloud Model Studio・シンガポール）',
  'options.doubaoChina': 'Doubao（Volcengine Ark・中国）',
  'options.openAiCompatible': 'OpenAI 互換',
  'options.localOpenAiCompatible': 'OpenAI 互換（ローカル）',
  'options.workspaceId': 'Model Studio のワークスペース ID',
  'options.workspaceHelp':
    '「ws-」で始まる ID だけを入力してください。選択したリージョンに応じて DuetSub が Responses API の URL を生成します。',
  'options.webSearch': '必要に応じて Qwen にウェブ検索を許可する',
  'options.webSearchHelp':
    '推論モードをオフにしたまま、Responses API の web_search ツールを使います。検索するかどうかはモデルが判断します。応答に時間がかかったり、追加料金が発生したりする場合があります。初期設定ではオフです。',
  'options.baseUrl': 'ベース URL',
  'options.apiKey': 'API キー',
  'options.model': 'モデル',
  'options.modelOptional': 'モデル（選択または直接入力）',
  'options.fallbackTarget':
    '英語と中国語（繁体字）の組み合わせでは、不足した字幕を自動で補えます。日本語や韓国語などへの翻訳は、プレーヤーで「AI で下段の字幕を再翻訳」を選んだときだけ実行されます。',
  'options.save': '保存',
  'options.test': '接続テスト',
  'options.notTested': '未テスト',
  'options.resetSuccess': '公式字幕の言語を初期設定に戻しました',
  'options.permissionDenied': 'この翻訳エンドポイントへのアクセスが許可されていません',
  'options.testing': 'テスト中…',
  'options.saved': '設定を保存しました。API キーは引き続き非表示です',
  'options.languageSaved': '表示言語を変更しました',
  'options.pairSaved': '公式字幕の言語を保存しました',
  'options.invalidPair': '有効な字幕言語を 2 つ、重複しないように選んでください',
  'options.otherLanguage': 'その他の言語…',
  'options.pair': '上段：{topName}（{topCode}）、下段：{bottomName}（{bottomCode}）{suffix}',
  'options.memoryDefault': '（初期設定）',
  'validation.modelRequired': 'モデル名を入力してください',
  'validation.workspaceInvalid': '有効な Model Studio のワークスペース ID を入力してください',
  'validation.baseUrlInvalid': 'ベース URL が無効です',
  'validation.credentialsInUrl': 'ベース URL に認証情報を含めることはできません',
  'validation.queryInUrl': 'ベース URL にクエリやフラグメントを含めることはできません',
  'validation.cloudRequiresHttps':
    'クラウドサービスには HTTPS が必要です。HTTP はローカルのループバック接続でのみ使用できます',
  'validation.localRequiresLoopback':
    'ローカルサービスには localhost またはループバックアドレスを指定してください',
  'validation.cloudRequiresKey': 'クラウドサービスには API キーが必要です',
  'connection.success': '接続に成功しました',
  'connection.failedHttp': '接続に失敗しました（HTTP {status}）',
  'connection.failedNetwork': '接続に失敗しました（ネットワークまたは CORS の問題）',
  'toggle.aria': 'DuetSub の二言語字幕のオンとオフを切り替える',
  'toggle.language': 'オプション',
  'toggle.languageTitle': '字幕オプション',
  'toggle.languageAria': 'DuetSub の字幕オプションを開く',
  'toggle.top': '上段の字幕',
  'toggle.bottom': '下段の字幕',
  'toggle.swap': '上下を入れ替える',
  'toggle.reloadOfficial': '公式字幕を再読み込み',
  'toggle.retranslate': 'AI で下段の字幕を再翻訳',
  'toggle.pip': 'ピクチャー イン ピクチャー',
  'toggle.pipExit': 'ピクチャー イン ピクチャーを終了',
  'pip.prompt': 'ピクチャー イン ピクチャーのご案内',
  'pip.action': 'ピクチャー イン ピクチャーを開始してコード編集に戻る',
  'pip.dismiss': '案内を閉じる',
  'toggle.openSettings': '設定を開く',
  'toggle.noOfficialSubtitles': '公式字幕は未読み込みです',
  'toggle.preferenceUnavailable': 'この作品では選択した言語を利用できません',
  'pair.label': '公式字幕（{top}）＋ 公式字幕（{bottom}）',
  'status.readyDefault': '公式字幕（英語）＋ 公式字幕（日本語）· 100%',
  'status.disabledFakeNotLoaded': 'オフ · テスト用字幕は未読み込みです',
  'status.disabledOfficialNotLoaded': 'オフ · 公式字幕は未読み込みです',
  'status.noRetranslate': '現在、上段の字幕から下段の字幕を再翻訳できません',
  'status.retranslating': 'AI で下段の字幕を再翻訳しています…',
  'status.waitingContent': 'オン · {site} の作品を識別できるまで待機中',
  'status.contentChanged': 'オン · {site} で再生中の作品が変わりました',
  'status.disabledLoadFake': 'オフ · クリックしてテスト用字幕を読み込む',
  'status.disabledLoadOfficial': 'オフ · クリックして公式字幕を読み込む',
  'status.enumerating': 'オン · {site} の字幕トラックを検索中…',
  'status.readingOfficial': 'この作品の公式字幕を読み込んでいます…',
  'status.waitingFakeMain': 'オン · MAIN のテスト用字幕を待機中',
  'status.switchingPair': '{pair} に切り替えています…',
  'status.savePairFailed': '公式字幕の言語設定をこの端末に保存できませんでした',
  'status.disabledSelectedPair': 'オフ · {pair} を選択中',
  'status.acquiringPair': '{pair} を取得しています…',
  'status.acquiringTopForAi': 'AI による再翻訳に必要な上段の公式字幕を取得しています…',
  'status.topReadyForAi': '上段の公式字幕を取得しました · AI で下段の字幕を再翻訳できます',
  'status.pairReady': '{pair} · 100%',
  'status.pairAligned': '{pair} の同期完了 · 100%',
  'status.disabledReloadCleared': 'オフ · 今回読み込んだ公式字幕を消去しました',
  'status.reloadingPair': '{pair} を再読み込みしています…',
  'status.selectedPairFailed': '選択した公式字幕の取得または復元に失敗しました',
  'status.noEnglishChinese': 'オン · 英語または中国語の字幕が見つかりません',
  'status.acquiringOfficial': 'オン · 公式字幕を取得中…',
  'status.maxOpenccReady': '英語の公式字幕に OpenCC 変換の繁体字字幕を同期 · 100%',
  'status.maxOfficialReady': '英語の公式字幕に繁体字の公式字幕を同期 · 100%',
  'status.openccReady': '公式字幕（簡体字）＋ OpenCC 変換（繁体字）· 100%',
  'status.englishChineseReady': '英語 ＋ 中国語（繁体字）· 100%',
  'status.officialMtReady': '公式字幕 ＋ 機械翻訳 · 100%',
  'status.officialTranslating': '公式字幕を表示中 · 翻訳しています…',
  'status.playbackReset': 'オン · {site} の再生状態をリセットしました',
  'status.adPaused': 'オン · 広告中は字幕を非表示にしています',
  'status.waitingClock': 'オン · 再生位置が確定するまで待機中',
  'status.fakeTracksReceived': 'オン · テスト用字幕を {count} トラック受信しました',
  'status.fakeDataReady': 'テストデータ：{pair} · 100%',
  'status.waitingFakePair': 'オン · {pair} のテスト用字幕がそろうまで待機中',
  'status.seekingPaused': 'オン · シーク中は字幕を非表示にしています',
  'status.notAcquired': 'オン · 2 つの字幕トラックがまだそろっていません',
  'status.videoClockReplaced': 'オン · {site} の動画の同期先を切り替えました',
  'status.configureTranslation': '公式字幕を表示中 · 設定で翻訳サービスを指定してください',
  'status.authorizeTranslation':
    '公式字幕を表示中 · 設定で翻訳エンドポイントへのアクセスを許可してください',
  'status.mtTranslating': '公式字幕 ＋ 機械翻訳 · 翻訳中…',
  'status.partialTranslationFailed': '公式字幕を表示中 · 一部の字幕を翻訳できませんでした',
  'status.youtubeEnableCaptions':
    'オン · YouTube の字幕を手動で一度オンにしてから、DuetSub を再試行してください',
  'status.acquisitionFailed': 'オン · 2 つの字幕トラックの取得または復元に失敗しました',
  'status.noOfficialCaptions': 'この作品の公式字幕を確認できませんでした',
  'status.available': '利用可能な言語：{labels}',
  'status.sameLanguage': '上下の字幕には別々の言語を選んでください',
  'status.topMissing': 'この作品には上段に指定した言語（{language}）の公式字幕がありません',
  'status.bottomMissing': 'この作品には下段に指定した言語（{language}）の公式字幕がありません',
  'status.bothMissing': 'この作品では {pair} を利用できません',
  'status.ambiguousLanguage': 'この作品の公式字幕の言語を特定できません',
  'source.official': '公式字幕（{language}）',
  'source.asr': '自動音声認識（{language}）',
  'source.platformMt': '配信サービスの機械翻訳（{language}）',
  'language.english': '英語',
  'language.traditionalChinese': '中国語（繁体字）',
};

const KO_MESSAGES: Record<UiMessageKey, string> = {
  'options.title': 'DuetSub 설정',
  'options.heading': 'DuetSub 설정',
  'options.intro': '자막은 여기에서 설정하고 접근을 허용한 엔드포인트에만 전송됩니다.',
  'options.interfaceLanguage': '표시 언어',
  'options.officialHeading': '공식 자막 언어',
  'options.loadingPreference': '저장된 설정을 불러오는 중…',
  'options.officialHelp':
    '목록에서 언어를 선택하거나 BCP-47 언어 태그를 직접 입력하세요. 이 설정은 모든 콘텐츠에 적용되지만 제공되는 자막은 콘텐츠마다 다릅니다. 저장한 후 재생 페이지를 새로고침하세요. 플레이어의 ‘자막 옵션’에서도 현재 콘텐츠에 제공되는 언어를 선택할 수 있습니다.',
  'options.topSubtitle': '위쪽 자막',
  'options.bottomSubtitle': '아래쪽 자막',
  'options.customLanguagePlaceholder': '예: is, uk, yue-Hant',
  'options.savePair': '자막 언어 저장',
  'options.resetPair': '위쪽은 영어, 아래쪽은 한국어로 초기화',
  'options.provider': '서비스 제공업체',
  'options.qwenChina': 'Qwen (Alibaba Cloud Model Studio · 중국)',
  'options.qwenSingapore': 'Qwen (Alibaba Cloud Model Studio · 싱가포르)',
  'options.doubaoChina': 'Doubao (Volcengine Ark · 중국)',
  'options.openAiCompatible': 'OpenAI 호환',
  'options.localOpenAiCompatible': '로컬 OpenAI 호환',
  'options.workspaceId': 'Model Studio 워크스페이스 ID',
  'options.workspaceHelp':
    'ws-로 시작하는 ID만 입력하세요. DuetSub가 선택한 리전에 맞춰 Responses API URL을 생성합니다.',
  'options.webSearch': '필요할 때 Qwen의 웹 검색 허용',
  'options.webSearchHelp':
    '추론 모드를 끈 상태로 Responses API의 web_search 도구를 사용합니다. 모델이 검색 여부를 결정하며, 응답이 느려지거나 추가 비용이 발생할 수 있습니다. 기본적으로 꺼져 있습니다.',
  'options.baseUrl': '기본 URL',
  'options.apiKey': 'API 키',
  'options.model': '모델',
  'options.modelOptional': '모델 (선택 또는 직접 입력)',
  'options.fallbackTarget':
    '영어와 중국어 번체 조합에서는 없는 자막을 자동으로 채울 수 있습니다. 한국어나 일본어로 번역하려면 플레이어에서 ‘AI로 아래쪽 자막 다시 번역’을 선택하세요.',
  'options.save': '저장',
  'options.test': '연결 테스트',
  'options.notTested': '테스트 전',
  'options.resetSuccess': '공식 자막 언어를 기본값으로 복원했습니다',
  'options.permissionDenied': '이 번역 엔드포인트에 대한 접근 권한이 없습니다',
  'options.testing': '테스트 중…',
  'options.saved': '설정을 저장했습니다. API 키는 계속 숨겨집니다',
  'options.languageSaved': '표시 언어를 변경했습니다',
  'options.pairSaved': '공식 자막 언어를 저장했습니다',
  'options.invalidPair': '유효한 자막 언어 두 개를 서로 다르게 선택하세요',
  'options.otherLanguage': '기타 언어…',
  'options.pair': '위쪽: {topName}({topCode}), 아래쪽: {bottomName}({bottomCode}){suffix}',
  'options.memoryDefault': ' (기본값)',
  'validation.modelRequired': '모델 이름을 입력하세요',
  'validation.workspaceInvalid': '유효한 Model Studio 워크스페이스 ID를 입력하세요',
  'validation.baseUrlInvalid': '기본 URL이 유효하지 않습니다',
  'validation.credentialsInUrl': '기본 URL에 인증 정보를 포함할 수 없습니다',
  'validation.queryInUrl': '기본 URL에 쿼리나 프래그먼트를 포함할 수 없습니다',
  'validation.cloudRequiresHttps':
    '클라우드 서비스에는 HTTPS가 필요합니다. HTTP는 로컬 루프백 연결에만 사용할 수 있습니다',
  'validation.localRequiresLoopback':
    '로컬 서비스에는 localhost 또는 루프백 주소를 사용하세요',
  'validation.cloudRequiresKey': '클라우드 서비스에는 API 키가 필요합니다',
  'connection.success': '연결에 성공했습니다',
  'connection.failedHttp': '연결에 실패했습니다 (HTTP {status})',
  'connection.failedNetwork': '연결에 실패했습니다 (네트워크 또는 CORS 문제)',
  'toggle.aria': 'DuetSub 이중 자막 켜기 또는 끄기',
  'toggle.language': '옵션',
  'toggle.languageTitle': '자막 옵션',
  'toggle.languageAria': 'DuetSub 자막 옵션 열기',
  'toggle.top': '위쪽 자막',
  'toggle.bottom': '아래쪽 자막',
  'toggle.swap': '위아래 바꾸기',
  'toggle.reloadOfficial': '공식 자막 다시 불러오기',
  'toggle.retranslate': 'AI로 아래쪽 자막 다시 번역',
  'toggle.pip': 'PIP 모드',
  'toggle.pipExit': 'PIP 모드 종료',
  'pip.prompt': 'PIP 모드 안내',
  'pip.action': 'PIP 모드를 켜고 코드 편집으로 돌아가기',
  'pip.dismiss': '안내 닫기',
  'toggle.openSettings': '설정 열기',
  'toggle.noOfficialSubtitles': '공식 자막을 아직 불러오지 않았습니다',
  'toggle.preferenceUnavailable': '이 콘텐츠에서는 선택한 언어를 사용할 수 없습니다',
  'pair.label': '공식 자막({top}) + 공식 자막({bottom})',
  'status.readyDefault': '공식 자막(영어) + 공식 자막(한국어) · 100%',
  'status.disabledFakeNotLoaded': '꺼짐 · 테스트 자막을 아직 불러오지 않았습니다',
  'status.disabledOfficialNotLoaded': '꺼짐 · 공식 자막을 아직 불러오지 않았습니다',
  'status.noRetranslate': '현재 위쪽 자막을 바탕으로 아래쪽 자막을 다시 번역할 수 없습니다',
  'status.retranslating': 'AI로 아래쪽 자막을 다시 번역하는 중…',
  'status.waitingContent': '켜짐 · {site} 콘텐츠를 식별할 수 있을 때까지 대기 중',
  'status.contentChanged': '켜짐 · {site}에서 재생 중인 콘텐츠가 변경되었습니다',
  'status.disabledLoadFake': '꺼짐 · 클릭하여 테스트 자막 불러오기',
  'status.disabledLoadOfficial': '꺼짐 · 클릭하여 공식 자막 불러오기',
  'status.enumerating': '켜짐 · {site} 자막 트랙을 찾는 중…',
  'status.readingOfficial': '현재 콘텐츠의 공식 자막을 불러오는 중…',
  'status.waitingFakeMain': '켜짐 · MAIN 테스트 자막 대기 중',
  'status.switchingPair': '{pair} 조합으로 변경하는 중…',
  'status.savePairFailed': '이 기기에 공식 자막 언어 설정을 저장하지 못했습니다',
  'status.disabledSelectedPair': '꺼짐 · {pair} 선택됨',
  'status.acquiringPair': '{pair} 불러오는 중…',
  'status.acquiringTopForAi': 'AI 재번역에 필요한 위쪽 공식 자막을 불러오는 중…',
  'status.topReadyForAi': '위쪽 공식 자막 준비 완료 · AI로 아래쪽 자막을 다시 번역할 수 있습니다',
  'status.pairReady': '{pair} · 100%',
  'status.pairAligned': '{pair} 동기화 완료 · 100%',
  'status.disabledReloadCleared': '꺼짐 · 이번에 불러온 공식 자막을 지웠습니다',
  'status.reloadingPair': '{pair} 다시 불러오는 중…',
  'status.selectedPairFailed': '선택한 공식 자막을 불러오거나 복원하지 못했습니다',
  'status.noEnglishChinese': '켜짐 · 사용 가능한 영어 또는 중국어 자막이 없습니다',
  'status.acquiringOfficial': '켜짐 · 공식 자막을 불러오는 중…',
  'status.maxOpenccReady': '공식 영어 자막에 OpenCC로 변환한 중국어 번체 자막 동기화 완료 · 100%',
  'status.maxOfficialReady': '공식 영어 자막에 공식 중국어 번체 자막 동기화 완료 · 100%',
  'status.openccReady': '공식 중국어 간체 자막 + OpenCC 변환 중국어 번체 자막 · 100%',
  'status.englishChineseReady': '영어 + 중국어(번체) · 100%',
  'status.officialMtReady': '공식 자막 + 기계 번역 · 100%',
  'status.officialTranslating': '공식 자막 표시 중 · 번역 중…',
  'status.playbackReset': '켜짐 · {site} 재생 상태가 초기화되었습니다',
  'status.adPaused': '켜짐 · 광고 중에는 자막이 숨겨집니다',
  'status.waitingClock': '켜짐 · 정확한 재생 위치를 확인하는 중',
  'status.fakeTracksReceived': '켜짐 · 테스트 자막 트랙 {count}개를 받았습니다',
  'status.fakeDataReady': '테스트 데이터: {pair} · 100%',
  'status.waitingFakePair': '켜짐 · {pair} 테스트 자막이 모두 도착할 때까지 대기 중',
  'status.seekingPaused': '켜짐 · 재생 위치를 이동하는 동안 자막이 숨겨집니다',
  'status.notAcquired': '켜짐 · 자막 트랙 두 개가 아직 준비되지 않았습니다',
  'status.videoClockReplaced': '켜짐 · {site} 동영상의 동기화 기준이 변경되었습니다',
  'status.configureTranslation': '공식 자막 표시 중 · 설정에서 번역 서비스를 구성하세요',
  'status.authorizeTranslation': '공식 자막 표시 중 · 설정에서 번역 엔드포인트 접근을 허용하세요',
  'status.mtTranslating': '공식 자막 + 기계 번역 · 번역 중…',
  'status.partialTranslationFailed': '공식 자막 표시 중 · 일부 자막을 번역하지 못했습니다',
  'status.youtubeEnableCaptions':
    '켜짐 · 먼저 YouTube 자막을 직접 한 번 켠 다음 DuetSub를 다시 시도하세요',
  'status.acquisitionFailed': '켜짐 · 자막 트랙 두 개를 불러오거나 복원하지 못했습니다',
  'status.noOfficialCaptions': '이 콘텐츠의 공식 자막을 확인할 수 없습니다',
  'status.available': '사용 가능한 언어: {labels}',
  'status.sameLanguage': '위쪽과 아래쪽 자막은 서로 다른 언어로 선택하세요',
  'status.topMissing': '이 콘텐츠에는 위쪽에 지정한 언어({language})의 공식 자막이 없습니다',
  'status.bottomMissing': '이 콘텐츠에는 아래쪽에 지정한 언어({language})의 공식 자막이 없습니다',
  'status.bothMissing': '이 콘텐츠에서는 {pair} 조합을 사용할 수 없습니다',
  'status.ambiguousLanguage': '이 콘텐츠의 공식 자막 언어를 정확히 확인할 수 없습니다',
  'source.official': '공식 자막({language})',
  'source.asr': '자동 음성 인식({language})',
  'source.platformMt': '플랫폼 기계 번역({language})',
  'language.english': '영어',
  'language.traditionalChinese': '중국어(번체)',
};

export const UI_MESSAGES: Readonly<
  Record<UiLanguage, Readonly<Record<UiMessageKey, string>>>
> = {
  'zh-Hans': ZH_HANS_MESSAGES,
  'zh-Hant': ZH_HANT_MESSAGES,
  en: EN_MESSAGES,
  ja: JA_MESSAGES,
  ko: KO_MESSAGES,
};

const KNOWN_RUNTIME_MESSAGES: Readonly<Record<string, UiMessageKey>> = {
  '請填寫模型名稱': 'validation.modelRequired',
  '請填寫有效的百煉 Workspace ID': 'validation.workspaceInvalid',
  'Base URL 無效': 'validation.baseUrlInvalid',
  'Base URL 不得包含憑據': 'validation.credentialsInUrl',
  'Base URL 不得包含查詢或片段': 'validation.queryInUrl',
  '雲端服務必須使用 HTTPS；HTTP 僅限本機 loopback':
    'validation.cloudRequiresHttps',
  '本地服務必須使用 localhost 或 loopback 位址':
    'validation.localRequiresLoopback',
  '雲端服務需要 API key': 'validation.cloudRequiresKey',
  '未授權此翻譯端點': 'options.permissionDenied',
  '連線成功': 'connection.success',
  '連線失敗（網路或 CORS）': 'connection.failedNetwork',
};

export function resolveUiLanguage(
  stored: unknown,
  browserLanguages: readonly string[] = [],
): UiLanguage {
  if (isUiLanguage(stored)) return stored;
  for (const language of browserLanguages) {
    const normalized = normalizeBrowserLanguage(language);
    if (normalized !== undefined) return normalized;
  }
  return 'en';
}

export async function loadUiLanguage(
  storage: UiLanguageStoragePort,
  browserLanguages: readonly string[] = [],
): Promise<UiLanguage> {
  const stored = await storage.get(UI_LANGUAGE_STORAGE_KEY);
  return resolveUiLanguage(
    stored[UI_LANGUAGE_STORAGE_KEY],
    browserLanguages,
  );
}

export async function saveUiLanguage(
  storage: UiLanguageStoragePort,
  language: UiLanguage,
): Promise<void> {
  await storage.set({ [UI_LANGUAGE_STORAGE_KEY]: language });
}

export function isUiLanguage(value: unknown): value is UiLanguage {
  return UI_LANGUAGES.some((language) => language === value);
}

export function translate(
  language: UiLanguage,
  key: UiMessageKey,
  values: Readonly<Record<string, string | number>> = {},
): string {
  return UI_MESSAGES[language][key].replace(
    /\{([a-zA-Z][a-zA-Z0-9]*)\}/gu,
    (placeholder, name: string) =>
      values[name] === undefined ? placeholder : String(values[name]),
  );
}

export function translateRuntimeMessage(
  language: UiLanguage,
  message: string,
): string {
  const known = KNOWN_RUNTIME_MESSAGES[message];
  if (known !== undefined) return translate(language, known);
  const http = /^連線失敗（HTTP (\d{3})）$/u.exec(message);
  return http === null
    ? message
    : translate(language, 'connection.failedHttp', { status: http[1] });
}

const languageNames = new Map<UiLanguage, Intl.DisplayNames>();

export function languageDisplayName(
  uiLanguage: UiLanguage,
  language: string,
  fallback = language,
): string {
  try {
    let names = languageNames.get(uiLanguage);
    if (!names) {
      names = new Intl.DisplayNames([uiLanguage], { type: 'language' });
      languageNames.set(uiLanguage, names);
    }
    return names.of(language) ?? fallback;
  } catch {
    return fallback;
  }
}

function normalizeBrowserLanguage(language: string): UiLanguage | undefined {
  const normalized = language.toLowerCase().replaceAll('_', '-');
  if (
    normalized === 'zh-hant' ||
    normalized.startsWith('zh-hant-') ||
    normalized === 'zh-tw' ||
    normalized.startsWith('zh-tw-') ||
    normalized === 'zh-hk' ||
    normalized.startsWith('zh-hk-') ||
    normalized === 'zh-mo' ||
    normalized.startsWith('zh-mo-')
  ) {
    return 'zh-Hant';
  }
  if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh-Hans';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  if (normalized === 'ja' || normalized.startsWith('ja-')) return 'ja';
  if (normalized === 'ko' || normalized.startsWith('ko-')) return 'ko';
  return undefined;
}
