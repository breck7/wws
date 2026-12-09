#! /usr/bin/env node

// NPM ecosystem includes
const parseArgs = require("minimist")
const path = require("path")
const fs = require("fs")
const os = require("os")
const child_process = require("child_process")
const express = require("express")
const dns = require("dns")
const util = require("util")
const readline = require("readline")

// Particles Includes
const { Disk } = require("scrollsdk/products/Disk.node.js")
const { Particle } = require("scrollsdk/products/Particle.js")
const { ScrollCli, SimpleCLI } = require("scroll")
const packageJson = require("./package.json")

// Constants
const WWS_VERSION = packageJson.version

const scrollCli = new ScrollCli().silence()

const sanitizeFolderName = name => name.toLowerCase().replace(/[^a-z0-9._]/g, "")

class WWSCli extends SimpleCLI {
  get wwsDir() {
    return path.join(os.homedir(), ".wws")
  }

  server = null
  async startCommand() {
    await this.init()
    const app = express()
    const port = 80

    // Promisify dns.lookup to use async/await
    const lookup = util.promisify(dns.lookup)

    // Await DNS lookup
    const { address } = await lookup("scroll")
    const scrollPointsToLocalhost = address === "127.0.0.1"

    if (!scrollPointsToLocalhost) console.log(`No DNS alias to Scroll detected. Run '${__dirname}/wws.js hosts' to enable http://scroll`)

    const hostname = scrollPointsToLocalhost ? "scroll" : "localhost"

    // Wrap app.listen in a Promise to await server start
    await new Promise((resolve, reject) => {
      this.server = app.listen(port, err => {
        if (err) {
          return reject(err)
        }
        console.log(`WWS running at http://${hostname}`)
        resolve()
      })
    })

    // Middleware to allow CORS
    app.use((req, res, next) => {
      res.setHeader("Access-Control-Allow-Origin", "*")
      next()
    })

    // Middleware to serve .scroll files as plain text
    // This should come BEFORE the static file serving middleware
    app.use(async (req, res, next) => {
      if (!req.url.endsWith(".scroll")) return next()
      res.setHeader("Content-Type", "text/plain; charset=utf-8")
      next()
    })

    // Serve static files from this.wwsDir
    app.use(express.static(this.wwsDir))

    return app
  }

  async stop() {
    await new Promise((resolve, reject) => {
      this.server.close(err => {
        if (err) {
          return reject(err) // Reject if an error occurs
        }
        console.log("Server stopped successfully")
        resolve() // Resolve when server has closed
      })
    })
  }

  async loadFolders() {
    const { wwsDir } = this
    const rootFilePath = path.join(__dirname, "root.scroll")
    const wws = scrollCli.sfs.newFile(Disk.read(rootFilePath), rootFilePath)
    await wws.singlePassFuse()
    await wws.scrollProgram.load()
    const { concepts } = wws.scrollProgram
    concepts.forEach(folder => (folder.copied = Disk.exists(path.join(wwsDir, folder.name))))
    this.folders = concepts
  }

  async init() {
    const { wwsDir } = this
    if (Disk.exists(wwsDir)) {
      await this.loadFolders()
      return true
    }

    Disk.mkdir(wwsDir)
    const initFolder = {
      "index.scroll": `World Wide Scroll\n`
    }
    Disk.writeObjectToDisk(wwsDir, initFolder)
    await this.loadFolders()
    return this.log(`\n👍 Initialized new WWS copy in '${wwsDir}'.`)
  }

  async buildIndexPage() {
    const { wwsDir } = this
    const indexFile = path.join(wwsDir, "index.scroll")
    const content = `title World Wide Scroll
metaTags
theme gazette
printTitle
buildHtml

center
Your copy of WWS is stored in \`${wwsDir}\`. ${this.copiedFolders.length}/${this.folders.length} folders copied. WWS version: ${WWS_VERSION}.

// todo: fix root includes in scroll and remove below.
// Note: header.scroll is an importOnly file. Strip the importOnly line when inlining it here,
// otherwise the whole index.scroll becomes importOnly and scroll refuses to build it.
${fs.readFileSync(path.join(__dirname, "header.scroll"), "utf8").replace(/^importOnly\n/, "")}

center
datatable
 data
  rootName
  ${this.copiedFolders.map(folder => folder.name).join("\n  ")}
 compose tag <div class="iframeHolder"><div><a href="{rootName}/index.html">~{rootName}</a></div><iframe src="{rootName}/index.html" frameborder="0" allow="geolocation 'none'; autoplay 'none'"></iframe></div>
  printColumn tag

wwsSnippetsParser
 extends printSnippetsParser
 cue snippets
 javascript
  makeSnippet(file, compileSettings) {
    const path = require("path")
    const folderName = file.folderPath.replace('${wwsDir}', "").split(path.sep)[1]
    return super.makeSnippet(file, compileSettings).replace('class="scrollTitle">', 'class="scrollTitle"><a href="' + folderName + '/index.html" style="color: gray;">~' + folderName + '</a><br>')
  }

thinColumns
snippets ${this.copiedFolders
      .map(folder => {
        const settings = this.getFolderSettings(folder.name)
        const snippets = settings.get("snippets")
        if (!snippets) return ""
        return folder.name + "/" + snippets
      })
      .filter(i => i)
      .join(" ")}
 limit 5
endColumns

# Uncopied (${this.uncopiedFolders.length}): ${this.uncopiedFolders.map(folder => `${folder.name}`).join(" - ")}

center
editButton
scrollVersionLink
editUrl https://github.com/breck7/wws/blob/main/wws.js
`
    Disk.write(indexFile, content)
    await scrollCli.buildCommand(wwsDir)
  }

  get copiedFolders() {
    return this.folders.filter(folder => folder.copied)
  }

  get uncopiedFolders() {
    return this.folders.filter(folder => !folder.copied)
  }

  async listCommand() {
    await this.init()
    const table = new Particle(
      this.folders.map(folder => {
        const { copied, name, description } = folder
        return {
          " ": copied ? "🟩" : "⬜️",
          Folder: name,
          Description: description
        }
      })
    )
    this.log(`There are currently ${this.folders.length} root folders in World Wide Scroll.`)
    this.log("")
    this.log(table.toFormattedTable())
    this.log("")
  }

  get count() {
    return this.copiedFolders.length
  }

  getFolderSettings(folderName) {
    const { wwsDir } = this
    const rootFolder = path.join(wwsDir, folderName)
    const wwsFile = path.join(rootFolder, "wws.scroll")
    if (!Disk.exists(wwsFile)) return new Particle()
    return new Particle(Disk.read(wwsFile))
  }

  getFolder(folderName) {
    return this.folders.find(folder => folder.name === folderName)
  }

  run(command, cwd) {
    // Never let git stop and ask for a username/password; fail fast instead.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" }
    return child_process.execSync(command, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString()
  }

  errorMessage(err) {
    const stderr = err.stderr ? err.stderr.toString().trim() : ""
    return (stderr || err.message || String(err)).split("\n").slice(0, 3).join(" ")
  }

  syncRepo(repoPath, source) {
    try {
      return this._syncRepo(repoPath, source)
    } catch (err) {
      const stderr = err.stderr ? err.stderr.toString() : ""
      if (/could not read Username|terminal prompts disabled|Authentication failed|Repository not found|Permission denied \(publickey\)/i.test(stderr))
        throw new Error(`${source} is private or the URL is wrong`)
      throw err
    }
  }

  _syncRepo(repoPath, source) {
    if (!Disk.exists(path.join(repoPath, ".git"))) {
      fs.rmSync(repoPath, { recursive: true, force: true })
      this.run(`git clone --single-branch ${source} "${repoPath}"`)
      return "cloned"
    }
    // Autostash so local edits don't block the pull.
    this.run(`git pull --rebase --autostash origin`, repoPath)
    return "updated"
  }

  async copyFolder(folderName) {
    const { wwsDir } = this
    const folder = this.getFolder(folderName)
    if (!folder) throw new Error(`No root folder '${folderName}' found.`)
    const rootFolder = path.join(wwsDir, folder.name)
    const warnings = []
    this.log(`${Disk.exists(path.join(rootFolder, ".git")) ? "Updating" : "copying"} ${folderName}`)
    this.syncRepo(rootFolder, folder.source)
    const settingsParticle = this.getFolderSettings(folder.name)
    settingsParticle
      .filter(particle => particle.getLine().startsWith("subfolder"))
      .forEach(subfolder => {
        const subfolderName = sanitizeFolderName(subfolder.atoms[1])
        try {
          this.syncRepo(path.join(rootFolder, subfolderName), subfolder.atoms[2])
        } catch (err) {
          warnings.push(`subfolder ${subfolderName}: ${this.errorMessage(err)}`)
        }
      })
    try {
      this.run(`scroll list | scroll build`, rootFolder)
    } catch (err) {
      warnings.push(`build: ${this.errorMessage(err)}`)
    }
    return warnings
  }

  closestFolder(query) {
    const q = query.toLowerCase()
    const names = this.folders.map(folder => folder.name)
    const scored = names
      .map(name => {
        const n = name.toLowerCase()
        let score = 0
        if (n === q) score = 100
        else if (n.endsWith("." + q)) score = 90
        else if (n.startsWith(q + ".")) score = 80
        else if (n.includes("." + q) || n.includes(q + ".")) score = 60
        else if (n.includes(q)) score = 40
        else return null
        return { name, score, len: name.length }
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || a.len - b.len)
    return scored.length && scored[0].score >= 40 ? scored[0].name : null
  }

  matchFolders(pattern) {
    const re = new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", "i")
    return this.folders.map(folder => folder.name).filter(name => re.test(name))
  }

  askYesNo(question) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    return new Promise(resolve => rl.question(question, answer => { rl.close(); resolve(/^y(es)?$/i.test(answer.trim())) }))
  }

  // todo: upstream this
  async executeUsersInstructionsFromShell(args = [], userIsPipingInput = process.platform !== "win32" && fs.fstatSync(0).isFIFO()) {
    await this.init()
    const command = args[0] === "up" ? "update" : args[0] // special case: "wws up" is a shortcut for "wws update"
    const commandName = `${command}${this.CommandFnDecoratorSuffix}`
    if (this[commandName]) return userIsPipingInput ? this._runCommandOnPipedStdIn(commandName) : this[commandName](args.slice(1))
    else if (command) {
      if (command.includes("*")) {
        const matches = this.matchFolders(command)
        if (!matches.length) return this.log(`No folders matching '${command}'.`)
        this.log(`Matching ${matches.length}: ${matches.join(", ")}`)
        return this.copyCommand(matches)
      }
      const folder = this.getFolder(command)
      if (folder) return this.copyCommand([command])
      const guess = this.closestFolder(command)
      if (guess) {
        if (process.stdin.isTTY) {
          const yes = await this.askYesNo(`Did you want '${guess}'? y/n `)
          if (yes) return this.copyCommand([guess])
          return
        }
        this.log(`No command '${command}'. Did you want '${guess}'? Try: wws ${guess}`)
        return
      }
      this.log(`No command '${command}'. Running help command.`)
    } else this.log(`No command provided. Running help command.`)
    return this.helpCommand()
  }

  async copyCommand(folderNames) {
    await this.init()
    let names = folderNames
    if (!folderNames.length) {
      names = this.copiedFolders.map(folder => folder.name)
    } else {
      const expanded = []
      for (const folderName of folderNames) {
        if (folderName.includes("*")) expanded.push(...this.matchFolders(folderName))
        else expanded.push(folderName)
      }
      names = [...new Set(expanded)]
      if (!names.length) return this.log(`No folders matching.`)
    }
    const ok = []
    const warned = []
    const failed = []
    for (const folderName of names) {
      try {
        const warnings = await this.copyFolder(folderName)
        if (warnings.length) {
          warned.push(folderName)
          warnings.forEach(warning => this.log(`  ⚠️  ${folderName} ${warning}`))
        } else ok.push(folderName)
      } catch (err) {
        failed.push({ folderName, message: this.errorMessage(err) })
        this.log(`  ❌ ${folderName}: ${this.errorMessage(err)}`)
      }
    }
    try {
      await this.buildIndexPage()
    } catch (err) {
      this.log(`❌ Index page build failed: ${this.errorMessage(err)}`)
    }
    this.log(`\n${ok.length} ok, ${warned.length} with warnings, ${failed.length} failed (of ${names.length}).`)
    failed.forEach(({ folderName, message }) => this.log(`  ❌ ${folderName}: ${message}`))
    if (failed.length) process.exitCode = 1
  }

  async allCommand() {
    await this.init()
    return this.copyCommand(this.matchFolders("*"))
  }

  updateCommand() {
    const isClone = Disk.exists(path.join(__dirname, ".git"))
    const command = isClone ? "git pull origin main" : "npm install -g breck7/wws"
    try { child_process.execSync(command, { cwd: isClone ? __dirname : os.homedir(), stdio: "inherit" }) } catch (err) { process.exitCode = 1 }
  }

  async deleteFolder(folderName) {
    const { wwsDir } = this
    const folderPath = path.join(wwsDir, folderName)

    if (!fs.existsSync(folderPath)) return this.log(`❌ Folder '${folderName}' does not exist.`)

    fs.rmSync(folderPath, { recursive: true, force: true })
  }

  async deleteCommand(folderNames = []) {
    await this.init()
    const { wwsDir, copiedFolders } = this

    if (folderNames.length === 0) return this.log("❌ No folder names provided. Please specify folders to delete.")

    for (const folderName of folderNames) {
      await this.deleteFolder(folderName)
    }

    await this.buildIndexPage()
  }

  get isLocalServerRunning() {
    return false
  }

  // buildCommand() {
  //   this.init()
  //   this.buildIndexPage()
  // }

  async openCommand() {
    // Trigger the terminal to run "open index.html", opening the users web browser:
    await this.init()
    const { wwsDir, isLocalServerRunning } = this
    const indexHtml = path.join(wwsDir, "index.html")
    const url = isLocalServerRunning ? "http://scroll/" : indexHtml
    console.log(`Your copy of WWS can be accessed with 'open ${indexHtml}' or 'open http://scroll/' (if server started). Now opening: '${url}'`)
    return child_process.exec(`open ${url}`)
  }

  get welcomeMessage() {
    return `\n🌎🌏📜 WELCOME TO WWS (v${WWS_VERSION})\n\nYou've copied ${this.count} folders out of ${this.folders.length}. Your copies are stored in ${this.wwsDir}`
  }
}

if (module && !module.parent) new WWSCli().executeUsersInstructionsFromShell(parseArgs(process.argv.slice(2))._)

module.exports = { WWSCli }
