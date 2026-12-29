'use strict'
// Ported from Citeora 2.5.1, model/LiteratureItem.ets (AGPL-3.0).

class LiteratureItem {
  id = 0
  itemType = 'journalArticle'
  title = ''
  author = ''
  year = 0
  publication = ''
  doi = ''
  bibKey = ''
  bibKeyLocked = false
  keywords = ''
  summary = ''
  volume = ''
  issue = ''
  pages = ''
  publisher = ''
  conference = ''
  place = ''
  edition = ''
  accessDate = ''
  link = ''
  readStatus = 0
  isStarred = false
  dateAdded = 0
  dateModified = 0
  /** 0 means active; otherwise the timestamp when the item entered the virtual trash. */
  deletedAt = 0
  // Deprecated: kept for backward compatibility during migration
  filePath = ''
  fileType = 'pdf'
  /** Whether this item has at least one primary attachment (PDF). Persisted in DB. */
  hasPrimaryAttachment = false

  // Normalize recognized labels from old free-text editors without converting
  // unknown imported kinds, or treating an unqualified degree as a PhD.
  static canonicalType(value) {
    if (!value) return ''
    switch (value.trim().toLowerCase().replace(/[\s_-]+/g, '')) {
      case 'article': case 'articlejournal': case 'journalarticle': case 'journal':
      case '期刊': case '期刊论文': case 'j': return 'journalArticle'
      case 'conferencepaper': case 'paperconference': case 'conference': case 'inproceedings':
      case '会议论文': case 'c': return 'conferencePaper'
      case 'book': case '专著': case '图书': case 'm': return 'book'
      case 'booksection': case 'chapter': case 'incollection': case 'inbook':
      case 'bookchapter': case '图书章节': case '书籍章节': return 'bookChapter'
      case 'phdthesis': case '博士论文': case '博士学位论文': case 'thesis': return 'thesis'
      case 'mastersthesis': case 'masterthesis': case "master'sthesis":
      case '硕士论文': case '硕士学位论文': return 'mastersthesis'
      case '学位论文': case 'unclassifiedthesis': case 'dissertation': case 'd': return 'unclassifiedThesis'
      case 'report': case 'techreport': case '研究报告': case '报告': case '技术报告': case 'r': return 'report'
      case 'patent': case '专利': case 'p': return 'patent'
      case 'standard': case '标准': case 's': return 'standard'
      case 'webpage': case '网页': case 'eb/ol': return 'webpage'
      case 'dataset': case '数据集': case 'ds': return 'dataset'
      case 'software': case '软件': case 'cp': return 'software'
      case 'preprint': case '预印本': return 'preprint'
      case 'online': case '在线资源': return 'online'
      case 'misc': case '其他文献': return 'misc'
      default: return value.trim()
    }
  }

  static validBibKey(key) {
    return typeof key === 'string' && /^[A-Za-z0-9_:.+\/-]{1,128}$/.test(key) && /[A-Za-z0-9]/.test(key)
  }

}

module.exports = LiteratureItem
