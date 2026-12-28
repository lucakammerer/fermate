import type { FileInfo } from "@fermate/core"
import { BookOpenText, FileText } from "lucide-react"
import { Link } from "wouter"
import { fileHref, nameOf } from "../lib/vault"

/** A note or a PDF in a list, with a few words about it at the right. */
export const FileRow = ({ file, about }: { file: FileInfo; about?: string }) => (
  <Link href={fileHref(file)} className="entry">
    {file.kind === "pdf" ? <BookOpenText className="icon" /> : <FileText className="icon" />}
    <span className="cut">{file.kind === "pdf" ? nameOf(file.path) : file.title}</span>
    {about && <small>{about}</small>}
  </Link>
)
