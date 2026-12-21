package com.oddoneout.partygame

import android.content.Context
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.UUID
import kotlin.random.Random

data class QuestionPair(
    val id: Int,
    val category: String,
    val majority: String,
    val imposter: String
)

data class RoomPlayer(
    val id: String,
    var name: String,
    val isHost: Boolean,
    val color: String,
    var score: Int = 0,
    var answer: String? = null,
    var voteTargetId: String? = null
)

class GameServer(
    private val context: Context,
    port: Int = 8080
) : NanoHTTPD(port) {

    private val lock = Any()
    private val palette = listOf(
        "#F43F5E", "#8B5CF6", "#06B6D4", "#10B981", "#F59E0B",
        "#EC4899", "#3B82F6", "#14B8A6", "#F97316", "#A855F7",
        "#84CC16", "#E11D48"
    )

    private val allQuestions = mutableListOf<QuestionPair>()
    private val usedQuestionIds = mutableSetOf<Int>()
    private val players = mutableListOf<RoomPlayer>()

    private var roomCode: String = generateRoomCode()
    private var phase: String = "LOBBY" // LOBBY, ANSWERING, REVEAL, RESULT
    private var roundNumber: Int = 0
    private var selectedCategories = mutableSetOf<String>()
    private var timerSeconds: Int = 180
    private var votingEnabled: Boolean = true
    private var revealStartedAt: Long = 0L

    private var currentPair: QuestionPair? = null
    private var currentImposterId: String? = null
    private var lastImposterId: String? = null
    private var lastRoundWinners = mutableListOf<String>()
    private var lastImposterCaught: Boolean = false

    init {
        loadQuestions()
    }

    private fun generateRoomCode(): String {
        val chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        return (1..4).map { chars[Random.nextInt(chars.length)] }.joinToString("")
    }

    private fun loadQuestions() {
        try {
            val stream = context.assets.open("www/questions.json")
            val text = BufferedReader(InputStreamReader(stream)).use { it.readText() }
            val arr = JSONArray(text)
            for (i in 0 until arr.length()) {
                val obj = arr.getJSONObject(i)
                allQuestions.add(
                    QuestionPair(
                        id = obj.getInt("id"),
                        category = obj.getString("category"),
                        majority = obj.getString("majority"),
                        imposter = obj.getString("imposter")
                    )
                )
            }
        } catch (_: Exception) {
        }
    }

    fun getRoomCode(): String = synchronized(lock) { roomCode }

    override fun serve(session: IHTTPSession): Response {
        val uri = session.uri ?: "/"
        val method = session.method

        if (method == Method.OPTIONS) {
            return corsResponse(newFixedLengthResponse(Response.Status.OK, "text/plain", ""))
        }

        if (uri.startsWith("/api/")) {
            return try {
                corsResponse(handleApi(uri, method, session))
            } catch (e: Exception) {
                val err = JSONObject().put("error", e.message ?: "Server error")
                corsResponse(newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "application/json", err.toString()))
            }
        }

        return serveStaticAsset(uri)
    }

    private fun corsResponse(res: Response): Response {
        res.addHeader("Access-Control-Allow-Origin", "*")
        res.addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        res.addHeader("Access-Control-Allow-Headers", "Content-Type")
        res.addHeader("Cache-Control", "no-store, no-cache, must-revalidate")
        return res
    }

    private fun serveStaticAsset(uri: String): Response {
        val cleanPath = when {
            uri == "/" || uri.isBlank() -> "index.html"
            else -> uri.trimStart('/').substringBefore("?")
        }
        if (cleanPath.contains("..")) {
            return newFixedLengthResponse(Response.Status.FORBIDDEN, "text/plain", "Forbidden")
        }
        val mime = when {
            cleanPath.endsWith(".html") -> "text/html; charset=utf-8"
            cleanPath.endsWith(".css") -> "text/css; charset=utf-8"
            cleanPath.endsWith(".js") -> "application/javascript; charset=utf-8"
            cleanPath.endsWith(".json") -> "application/json; charset=utf-8"
            cleanPath.endsWith(".svg") -> "image/svg+xml"
            cleanPath.endsWith(".png") -> "image/png"
            else -> "application/octet-stream"
        }
        return try {
            val bytes = context.assets.open("www/$cleanPath").use { it.readBytes() }
            val res = newFixedLengthResponse(Response.Status.OK, mime, bytes.inputStream(), bytes.size.toLong())
            res.addHeader("Cache-Control", "no-store")
            res
        } catch (_: Exception) {
            newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Not Found")
        }
    }

    private fun readJsonBody(session: IHTTPSession): JSONObject {
        val map = HashMap<String, String>()
        session.parseBody(map)
        val raw = map["postData"] ?: "{}"
        return if (raw.isBlank()) JSONObject() else JSONObject(raw)
    }

    private fun jsonOk(obj: JSONObject): Response {
        return newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", obj.toString())
    }

    private fun jsonError(msg: String, status: Response.Status = Response.Status.BAD_REQUEST): Response {
        return newFixedLengthResponse(status, "application/json; charset=utf-8", JSONObject().put("error", msg).toString())
    }

    private fun handleApi(uri: String, method: Method, session: IHTTPSession): Response {
        return when {
            uri == "/api/state" && method == Method.GET -> {
                val playerId = session.parameters["playerId"]?.firstOrNull() ?: ""
                synchronized(lock) {
                    jsonOk(buildStateFor(playerId))
                }
            }
            uri == "/api/join" && method == Method.POST -> {
                val body = readJsonBody(session)
                val name = body.optString("name", "").trim().take(20)
                val isHost = body.optBoolean("isHost", false)
                if (name.isEmpty()) return jsonError("Please enter a player name.")
                synchronized(lock) {
                    if (players.size >= 12) return jsonError("Room is full (max 12 players).")
                    val existing = players.find { it.name.equals(name, ignoreCase = true) }
                    val player = if (existing != null) {
                        existing
                    } else {
                        val color = palette[players.size % palette.size]
                        val p = RoomPlayer(
                            id = UUID.randomUUID().toString().substring(0, 8),
                            name = name,
                            isHost = isHost,
                            color = color
                        )
                        players.add(p)
                        p
                    }
                    val resp = JSONObject()
                        .put("playerId", player.id)
                        .put("roomCode", roomCode)
                        .put("state", buildStateFor(player.id))
                    jsonOk(resp)
                }
            }
            uri == "/api/kick" && method == Method.POST -> {
                val body = readJsonBody(session)
                val targetId = body.optString("targetId", "")
                synchronized(lock) {
                    players.removeAll { it.id == targetId && !it.isHost }
                    if (phase == "ANSWERING" && players.isNotEmpty() && players.all { it.answer != null }) {
                        phase = "REVEAL"
                        revealStartedAt = System.currentTimeMillis()
                    }
                    jsonOk(JSONObject().put("ok", true))
                }
            }
            uri == "/api/settings" && method == Method.POST -> {
                val body = readJsonBody(session)
                synchronized(lock) {
                    if (body.has("categories")) {
                        val arr = body.getJSONArray("categories")
                        selectedCategories.clear()
                        for (i in 0 until arr.length()) {
                            selectedCategories.add(arr.getString(i))
                        }
                    }
                    if (body.has("timerSeconds")) {
                        timerSeconds = body.optInt("timerSeconds", 180)
                    }
                    if (body.has("votingEnabled")) {
                        votingEnabled = body.optBoolean("votingEnabled", true)
                    }
                    jsonOk(JSONObject().put("ok", true))
                }
            }
            uri == "/api/start" && method == Method.POST -> {
                synchronized(lock) {
                    if (players.size < 3) return jsonError("Need at least 3 players to start!")
                    startNewRoundLocked()
                    jsonOk(JSONObject().put("ok", true))
                }
            }
            uri == "/api/answer" && method == Method.POST -> {
                val body = readJsonBody(session)
                val playerId = body.optString("playerId", "")
                val answer = body.optString("answer", "").trim().take(200)
                if (answer.isEmpty()) return jsonError("Please type an answer first.")
                synchronized(lock) {
                    if (phase != "ANSWERING") return jsonError("Not currently in answering phase.")
                    val p = players.find { it.id == playerId } ?: return jsonError("Player not found.")
                    p.answer = answer
                    if (players.all { it.answer != null }) {
                        phase = "REVEAL"
                        revealStartedAt = System.currentTimeMillis()
                    }
                    jsonOk(buildStateFor(playerId))
                }
            }
            uri == "/api/force_reveal" && method == Method.POST -> {
                synchronized(lock) {
                    if (phase == "ANSWERING") {
                        players.forEach { if (it.answer == null) it.answer = "(No answer submitted)" }
                        phase = "REVEAL"
                        revealStartedAt = System.currentTimeMillis()
                    }
                    jsonOk(JSONObject().put("ok", true))
                }
            }
            uri == "/api/vote" && method == Method.POST -> {
                val body = readJsonBody(session)
                val playerId = body.optString("playerId", "")
                val targetId = body.optString("targetId", "")
                synchronized(lock) {
                    if (phase != "REVEAL") return jsonError("Voting is only open during the reveal phase.")
                    val p = players.find { it.id == playerId } ?: return jsonError("Player not found.")
                    p.voteTargetId = targetId
                    jsonOk(buildStateFor(playerId))
                }
            }
            uri == "/api/reveal_imposter" && method == Method.POST -> {
                synchronized(lock) {
                    if (phase == "REVEAL") {
                        finalizeRoundLocked()
                    }
                    jsonOk(JSONObject().put("ok", true))
                }
            }
            uri == "/api/back_to_lobby" && method == Method.POST -> {
                synchronized(lock) {
                    phase = "LOBBY"
                    currentPair = null
                    currentImposterId = null
                    players.forEach {
                        it.answer = null
                        it.voteTargetId = null
                    }
                    jsonOk(JSONObject().put("ok", true))
                }
            }
            uri == "/api/add_custom_question" && method == Method.POST -> {
                val body = readJsonBody(session)
                val maj = body.optString("majority", "").trim()
                val imp = body.optString("imposter", "").trim()
                if (maj.isEmpty() || imp.isEmpty()) return jsonError("Both questions are required.")
                synchronized(lock) {
                    val nextId = (allQuestions.maxOfOrNull { it.id } ?: 1000) + 1
                    allQuestions.add(QuestionPair(nextId, "Custom", maj, imp))
                    jsonOk(JSONObject().put("ok", true).put("totalQuestions", allQuestions.size))
                }
            }
            else -> jsonError("Unknown endpoint", Response.Status.NOT_FOUND)
        }
    }

    private fun startNewRoundLocked() {
        val pool = allQuestions.filter {
            selectedCategories.isEmpty() || selectedCategories.contains(it.category)
        }.ifEmpty { allQuestions }

        var available = pool.filter { !usedQuestionIds.contains(it.id) }
        if (available.isEmpty()) {
            usedQuestionIds.clear()
            available = pool
        }
        val picked = available[Random.nextInt(available.size)]
        usedQuestionIds.add(picked.id)
        currentPair = picked

        val eligibleImposters = if (players.size > 3 && lastImposterId != null) {
            players.filter { it.id != lastImposterId }
        } else {
            players
        }
        val imp = eligibleImposters[Random.nextInt(eligibleImposters.size)]
        currentImposterId = imp.id
        lastImposterId = imp.id

        players.forEach {
            it.answer = null
            it.voteTargetId = null
        }
        lastRoundWinners.clear()
        lastImposterCaught = false
        roundNumber++
        phase = "ANSWERING"
    }

    private fun finalizeRoundLocked() {
        phase = "RESULT"
        lastRoundWinners.clear()
        val impId = currentImposterId ?: return
        if (!votingEnabled) return

        val votesFor = mutableMapOf<String, Int>()
        players.forEach { p ->
            val t = p.voteTargetId
            if (t != null && p.id != impId) {
                votesFor[t] = (votesFor[t] ?: 0) + 1
            }
        }
        val impVotes = votesFor[impId] ?: 0
        val maxVotes = votesFor.values.maxOrNull() ?: 0
        val caught = impVotes > 0 && impVotes == maxVotes
        lastImposterCaught = caught

        if (caught) {
            players.forEach { p ->
                if (p.id != impId && p.voteTargetId == impId) {
                    p.score += 1
                    lastRoundWinners.add(p.name)
                }
            }
        } else {
            val imp = players.find { it.id == impId }
            if (imp != null) {
                imp.score += 2
                lastRoundWinners.add(imp.name)
            }
        }
    }

    private fun buildStateFor(playerId: String): JSONObject {
        val me = players.find { it.id == playerId }
        val obj = JSONObject()
        obj.put("roomCode", roomCode)
        obj.put("phase", phase)
        obj.put("roundNumber", roundNumber)
        obj.put("timerSeconds", timerSeconds)
        obj.put("votingEnabled", votingEnabled)
        obj.put("revealStartedAt", revealStartedAt)
        obj.put("serverNow", System.currentTimeMillis())
        obj.put("totalQuestions", allQuestions.size)
        obj.put("usedCount", usedQuestionIds.size)
        obj.put("isInRoom", me != null)
        obj.put("isHost", me?.isHost == true)

        val catsArr = JSONArray()
        selectedCategories.forEach { catsArr.put(it) }
        obj.put("selectedCategories", catsArr)

        val pArr = JSONArray()
        players.forEach { p ->
            val po = JSONObject()
                .put("id", p.id)
                .put("name", p.name)
                .put("isHost", p.isHost)
                .put("color", p.color)
                .put("score", p.score)
                .put("hasAnswered", p.answer != null)
                .put("hasVoted", p.voteTargetId != null)
            if (phase == "REVEAL" || phase == "RESULT") {
                po.put("answer", p.answer ?: "")
            }
            if (phase == "RESULT") {
                po.put("voteTargetId", p.voteTargetId ?: "")
                val targetName = players.find { it.id == p.voteTargetId }?.name ?: ""
                po.put("voteTargetName", targetName)
            }
            pArr.put(po)
        }
        obj.put("players", pArr)

        if (me != null) {
            obj.put("myAnswer", me.answer ?: "")
            obj.put("myVote", me.voteTargetId ?: "")
        }

        val pair = currentPair
        if (pair != null) {
            obj.put("category", pair.category)
            if (phase == "ANSWERING" && me != null) {
                val myQ = if (me.id == currentImposterId) pair.imposter else pair.majority
                obj.put("myQuestion", myQ)
            }
            if (phase == "REVEAL") {
                obj.put("majorityQuestion", pair.majority)
            }
            if (phase == "RESULT") {
                obj.put("majorityQuestion", pair.majority)
                obj.put("imposterQuestion", pair.imposter)
                obj.put("imposterId", currentImposterId ?: "")
                val impName = players.find { it.id == currentImposterId }?.name ?: ""
                obj.put("imposterName", impName)
                obj.put("imposterCaught", lastImposterCaught)
                val wArr = JSONArray()
                lastRoundWinners.forEach { wArr.put(it) }
                obj.put("winners", wArr)
            }
        }
        return obj
    }
}
