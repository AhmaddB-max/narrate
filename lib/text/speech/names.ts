/**
 * Names from literature, history, music, art and geography that dictionaries
 * miss or give as American surnames ("Camus", "Chopin", "Siobhan"). Written by
 * hand for this app, in misaki's American phonemes; British voices get the
 * same sounds with British vowels unless a second form is given after "/".
 * Used only for capitalised words.
 */
import { toBritish } from "./foreign";

const TABLE = `
goethe ɡˈɜɹtə, dostoyevsky dˌɑstəjˈɛfski, dostoevsky dˌɑstəjˈɛfski, dostoyevski dˌɑstəjˈɛfski, turgenev tʊɹɡˈAnjəf, chekhov ʧˈɛkɔf, tolstoy tˈOlstˌY, gogol ɡˈOɡᵊl, nabokov nəbˈOkəf, bulgakov bʊlɡˈɑkəf, pasternak pˈæstəɹnˌæk, lermontov lˈɛɹməntˌɔf, solzhenitsyn sˌOlʒənˈitsɪn, gorky ɡˈɔɹki, akhmatova ɑkmˈɑtəvə
camus kæmˈu, proust pɹˈust, flaubert flObˈɛɹ, balzac bˈɔlzæk, baudelaire bOdəlˈɛɹ, rimbaud ɹæmbˈO, verlaine vɛɹlˈɛn, corneille kɔɹnˈA, diderot dˌidəɹˈO, barthes bˈɑɹt, bourdieu bʊɹdjˈu, montaigne mɑntˈAn, cocteau kɑktˈO, colette kOlˈɛt, maupassant mˌOpəsˈɑn, mallarme mˌælɑɹmˈA, stendhal stɛndˈɑl, beauvoir bOvwˈɑɹ, foucault fukˈO, sade sˈɑd, saint-exupery sˌæntɪɡzˌupəɹˈi, lafontaine lˌɑfɔntˈɛn, zola zˈOlə, gautier ɡOtjˈA, nerval nɛɹvˈɑl, apollinaire əpˌɑlɪnˈɛɹ, breton bɹətˈɔn, malraux mælɹˈO, giraudoux ʒˌiɹOdˈu, anouilh ɑnˈuj, ionesco ˌiənˈɛskO, genet ʒənˈA, robespierre ɹˈObzpjɛɹ, danton dɑntˈɔn, marat məɹˈɑ, mirabeau mˈɪɹəbˌO, talleyrand tˈælɪɹˌænd, richelieu ɹˈɪʃəlˌu, mazarin mˈæzəɹˌæn, colbert kOlbˈɛɹ, lafayette lˌæfiˈɛt, clemenceau klˌɛmənsˈO, poincare pwˌæŋkɑɹˈA, petain pAtˈæn, dreyfus dɹˈAfəs, haussmann hˈWsmən, buonaparte bwˌOnəpˈɑɹti, josephine ʤˈOzəfˌin, comte kˈɔnt, durkheim dˈɜɹkhIm, levi-strauss lˌAvistɹˈWs, bossuet bˌɔswˈA, pascal pæskˈæl, fermat fɛɹmˈɑ, laplace ləplˈɑs, lavoisier ləvwˈɑziˌA, lagrange ləɡɹˈɑnʒ, galois ɡælwˈɑ, cauchy kOʃˈi, fourier fˈʊɹiˌA, ampere ˈæmpɛɹ, becquerel bˌɛkəɹˈɛl, broglie bɹˈY, descartes dAkˈɑɹt, daumier dOmjˈA
chopin ʃˈOpæn, bizet bizˈA, berlioz bˈɛɹliˌOz, debussy dˌɛbjusˈi, ravel ɹəvˈɛl, gounod ɡunˈO, faure fɔɹˈA, massenet mˌæsənˈA, satie sɑtˈi, boulez bulˈɛz, poulenc pulˈæŋk, manet mænˈA, monet mOnˈA, degas dAɡˈɑ, renoir ɹənwˈɑɹ, cezanne sAzˈæn, gauguin ɡOɡˈæn, matisse mətˈis, seurat səɹˈɑ, rodin ɹOdˈæn, magritte məɡɹˈit, toulouse-lautrec tulˈuzlOtɹˈɛk, corot kəɹˈO, courbet kʊɹbˈA, delacroix dˌɛləkɹwˈɑ, ingres ˈæŋɡɹə, watteau wɑtˈO, poussin pusˈæn, braque bɹˈɑk, duchamp duʃˈɑn, chagall ʃəɡˈɑl, miro miɹˈO, dali dˈɑli, gaudi ɡˈWdi, velazquez vəlˈɑskɛz, goya ɡˈYə, bruegel bɹˈYɡᵊl, brueghel bɹˈYɡᵊl, rubens ɹˈubənz, vermeer vəɹmˈɪɹ, van-gogh vænɡˈO, gogh ɡˈO/ɡˈɒf, botticelli bˌɑtɪʧˈɛli, bernini bəɹnˈini, caravaggio kˌæɹəvˈɑʤiO, giotto ʤˈɑtO, raphael ɹˈæfAˌɛl, modigliani mOdˌɪljˈɑni, tiepolo tiˈɛpəlO, tintoretto tˌɪntəɹˈɛtO, veronese vˌɛɹənˈAzA, durer dˈʊɹəɹ, klimt klˈɪmt, schiele ʃˈilə, munch mˈʊŋk, escher ˈɛʃəɹ
wagner vˈɑɡnəɹ, brahms bɹˈɑmz, bach bˈɑk, handel hˈændᵊl, haydn hˈIdᵊn, mahler mˈɑləɹ, dvorak dvˈɔɹʒæk, janacek jˈɑnəʧˌɛk, smetana smˈɛtənə, bartok bˈɑɹtɑk, kodaly kOdˈI, grieg ɡɹˈiɡ, sibelius sɪbˈAliəs, prokofiev pɹəkˈɔfiˌɛf, rachmaninoff ɹɑkmˈɑnɪnˌɔf, rachmaninov ɹɑkmˈɑnɪnˌɔf, tchaikovsky ʧIkˈɔfski, mussorgsky məsˈɔɹɡski, scriabin skɹiˈɑbɪn, verdi vˈɛɹdi, paganini pˌæɡənˈini, scarlatti skɑɹlˈɑti, salieri sˌæljˈɛɹi, monteverdi mˌɑntəvˈɛɹdi, rossini ɹəsˈini
nietzsche nˈiʧə, schopenhauer ʃˈOpənhˌWəɹ, wittgenstein vˈɪtɡənʃtˌIn, heidegger hˈIdɛɡəɹ, hegel hˈAɡᵊl, kant kˈɑnt, husserl hˈʊsəɹl, habermas hˈɑbəɹmˌɑs, adorno ədˈɔɹnO, weber vˈAbəɹ, leibniz lˈIbnɪts, fichte fˈɪktə, schelling ʃˈɛlɪŋ, kierkegaard kˈɪɹkəɡˌɑɹd, marx mˈɑɹks, engels ˈɛŋɡᵊlz, brecht bɹˈɛkt, rilke ɹˈɪlkə, hesse hˈɛsə, boll bˈʊl, zweig zwˈIɡ, mann mˈɑn, heine hˈInə, musil mˈuzɪl, remarque ɹəmˈɑɹk, grimm ɡɹˈɪm, holderlin hˈɜɹldəɹlˌin, novalis nOvˈɑlɪs, kleist klˈIst, heisenberg hˈIzənbˌɜɹɡ, schrodinger ʃɹˈOdɪŋəɹ, einstein ˈInstˌIn, planck plˈɑŋk, riemann ɹˈimɑn, euler ˈYləɹ, gauss ɡˈWs, rontgen ɹˈɛntɡən, goering ɡˈɜɹɪŋ, goring ɡˈɜɹɪŋ, goebbels ɡˈɜɹbᵊlz, rommel ɹˈɑmᵊl, eichmann ˈIkmən, bismarck bˈɪzmɑɹk, blucher blˈukəɹ, metternich mˈɛtəɹnɪk, ribbentrop ɹˈɪbəntɹˌɑp, speer ʃpˈɛɹ, schliemann ʃlˈimɑn, frankfurt fɹˈæŋkfəɹt, volkswagen vˈOksvˌɑɡən, wehrmacht vˈɛɹmɑkt, luftwaffe lˈʊftwˌɑfə, bundestag bˈʊndəstˌɑɡ, reichstag ɹˈIkstˌɑɡ, zeitgeist zˈItɡIst, stasi ʃtˈɑzi, munchen mˈunʃən, koln kˈɜɹln, gutenberg ɡˈutənbˌɜɹɡ
borges bˈɔɹhAs, lorca lˈɔɹkə, marquez mɑɹkˈɛz, quixote kihˈOti, cervantes səɹvˈæntiz, calvino kælvˈinO, eco ˈɛkO, boccaccio bOkˈɑʧiˌO, petrarch pˈɛtɹɑɹk, machiavelli mˌækiəvˈɛli, medici mˈɛdəʧi, borgia bˈɔɹʤə, garibaldi ɡˌæɹəbˈɔldi, cavour kəvˈʊɹ, mussolini mˌusəlˈini, leeuwenhoek lˈAvənhˌʊk, huygens hˈIɡənz, spinoza spɪnˈOzə, erasmus ɪɹˈæzməs, tycho tˈIkO, brahe bɹˈɑhi, bohr bˈɔɹ, kundera kˈʊndəɹə, havel hˈɑvəl, kafka kˈɑfkə, milosz mˈiwɔʃ, szymborska ʃɪmbˈɔɹskə, wojtyla vYtˈɪwə, walesa vəwˈɛnsə, lodz wˈuʤ, krakow kɹˈɑkˌW, ceausescu ʧWʃˈɛsku, milosevic mɪlˈOʃəvˌɪʧ, zelensky zəlˈɛnski, putin pˈutɪn, khrushchev kɹˈusʧɔf, gorbachev ɡˈɔɹbəʧˌɔf, brezhnev bɹˈɛʒnɛf, trotsky tɹˈɑtski, stalin stˈɑlɪn, ibsen ˈɪbsən, strindberg stɹˈɪndbˌɜɹɡ, bjork bjˈɜɹk, knausgaard knˈWsɡɑɹd, hamsun hˈɑmsʊn
siobhan ʃɪvˈɔn, niamh nˈiv, aoife ˈifə, saoirse sˈɜɹʃə, caoimhe kwˈivə, eoin ˈOɪn, oisin ʌʃˈin, padraig pˈɔɹɪk, cuchulain kuhˈʊlɪn, cuchulainn kuhˈʊlɪn, sean ʃˈɔn, seamus ʃˈAməs, sinead ʃɪnˈAd, grainne ɡɹˈɔnjə, ciaran kˈɪɹən, yeats jˈAts, synge sˈɪŋ, taoiseach tˈiʃək, brigid bɹˈɪʤɪd, rhys ɹˈis, llewellyn luˈɛlɪn, angharad æŋhˈæɹəd, gwyneth ɡwˈɪnəθ, wilde wˈIld, keats kˈits, pepys pˈips, cholmondeley ʧˈʌmli, featherstonehaugh fˈænʃˌɔ, marlborough mˈɔlbəɹə, brougham bɹˈuəm, bohun bˈun, beauchamp bˈiʧəm, belvoir bˈivəɹ, leicester lˈɛstəɹ, gloucester ɡlˈɑstəɹ, worcester wˈʊstəɹ, warwick wˈɔɹɪk, norwich nˈɔɹɪʤ, birmingham bˈɜɹmɪŋhæm/bˈɜːmɪŋəm, edinburgh ˈɛdənbˌɜɹə/ˈɛdɪnbəɹə, southwark sˈʌðəɹk, thames tˈɛmz, magdalen mˈɔdlɪn, cowper kˈupəɹ, crichton kɹˈItən, menzies mˈɛnziz, colquhoun kəhˈun, bosham bˈɑzəm, hermione həɹmˈIəni, penelope pənˈɛləpi, ralph ɹˈælf, evelyn ˈɛvəlɪn/ˈiːvlɪn, louise luˈiz, marie məɹˈi, maria məɹˈiə, anaïs ənˈAɪs, rene ɹənˈA, renee ɹənˈA, andre ˈɑndɹA, francois fɹɑnswˈɑ, francoise fɹɑnswˈɑz, guillaume ɡijˈOm, etienne ˌAtiˈɛn, benoit bənwˈɑ, thierry tjˈɛɹi, laurent lɔɹˈɑn, henri ɑnɹˈi, yvette ivˈɛt, yvonne ivˈɑn, genevieve ʤˈɛnəvˌiv, aimee AmˈA, jacques ʒˈɑk, jean-jacques ʒˌɑnʒˈɑk, jean-paul ʒˌɑnpˈɔl, jean-luc ʒˌɑnlˈuk, jean-pierre ʒˌɑnpjˈɛɹ, pierre piˈɛɹ, hercule ɛɹkjˈul, poirot pwɑɹˈO, jorge hˈɔɹhA, javier hɑviˈɛɹ, guillermo ɡijˈɛɹmO, ximena himˈAnə, joaquin wɑkˈin, jose hOzˈA, juan wˈɑn, diego diˈAɡO, hugo hjˈuɡO, siegfried sˈiɡfɹid, wilhelm vˈɪlhɛlm, johann jˈOhɑn, johannes jOhˈɑnəs, ludwig lˈudvɪɡ, jurgen jˈɜɹɡən, hans hˈɑns, heinrich hˈInɹɪk, friedrich fɹˈidɹɪk, ernst ˈɛɹnst, giovanni ʤOvˈɑni, giuseppe ʤusˈɛpi, giacomo ʤˈɑkəmO, luigi luˈiʤi, guido ɡwˈidO, giulia ʤˈuljə, giorgio ʤˈɔɹʤO, sergei sˌɛɹɡˈA, nikolai nˈikəlˌI, nikolay nˈikəlˌI, dmitri dəmˈitɹi, ivan ˈIvən, alexei əlˈɛksˌA, andrei ˈɑndɹA, mikhail mɪkˈIl, vladimir vlˈædɪmˌɪɹ, tatiana tˌɑtiˈɑnə, natasha nətˈɑʃə, vasili vəsˈili, vasily vəsˈili, pyotr pjˈOtəɹ, petya pˈɛtjə, katerina kˌætəɹˈinə, anatole ˈænətˌOl, sonya sˈOnjə, sonia sˈOnjə, igor ˈiɡɔɹ, ilya ˈiljə, xi ʃˈi, jinping ʤˌɪnpˈɪŋ, tzu tsˈu, lao-tzu lˌWdzˈʌ, nguyen wˈɪn, laozi lˌWdzˈʌ, mao mˈW, zhou ʤˈO, tagore təɡˈɔɹ, mishima mˈiʃɪmə, kawabata kˌɑwəbˈɑtə, hokusai hˈOksˌI, hiroshima hˌiɹOʃˈimə, kyoto kiˈOtO, osaka Osˈɑkə
versailles vɛɹsˈI, louvre lˈuvɹə, marseille mɑɹsˈA, marseilles mɑɹsˈA, bordeaux bɔɹdˈO, cannes kˈæn, calais kælˈA, reims ɹˈimz, rheims ɹˈimz, rouen ɹuˈɑn, dijon diʒˈɔn, lyon liˈɔn, lyons liˈɔn, loire lwˈɑɹ, seine sˈɛn, nimes nˈim, amiens ˈæmiənz, arles ˈɑɹl, avignon ˌævinjˈɔn, grenoble ɡɹənˈObᵊl, orleans ˈɔɹliənz, boulogne bulˈYn, toulouse tulˈuz, montmartre mɔnmˈɑɹtɹə, montparnasse mˌɔnpɑɹnˈɑs, elysees ˌAlizˈA, champs-elysees ʃˌɑnzAlizˈA, sorbonne sɔɹbˈɑn, bastille bæstˈil, tuileries twˈiləɹiz, ypres ˈipɹə, bruges bɹˈuʒ, liege liˈɛʒ, mons mˈɔnz, verdun vəɹdˈʌn, neuchatel nˌuʃətˈɛl, valais vælˈA, vaud vˈO, lausanne lOzˈæn, appenzell ˈæpənzˌɛl, interlaken ˈɪntəɹlˌɑkən, basel bˈɑzᵊl, bern bˈɜɹn, zurich zˈʊɹɪk/zjˈʊəɹɪk, gallen ɡˈælən, winterthur vˈɪntəɹtˌʊɹ, zug zˈuɡ, zurichsee zˈʊɹɪksˌA, ticino tɪʧˈinO, graubunden ɡɹˈWbˌundən, liechtenstein lˈɪktənstˌIn, luzern lutsˈɛɹn, davos dævˈOs, cracow kɹˈækW, seville səvˈɪl, cadiz kədˈɪz, cordoba kˈɔɹdəbə, ibiza ɪbˈiθə, rioja ɹiˈOhə, oaxaca wəhˈɑkə, tijuana tˌiəwˈɑnə, quebec kwəbˈɛk, des-moines dəmˈYn, moines mˈYn, new-orleans nˌuˈɔɹliənz, macbeth məkbˈɛθ, iago iˈɑɡO, laertes lAˈɛɹtiz, desdemona dˌɛzdəmˈOnə, cassio kˈæsiˌO, petruchio pətɹˈukiˌO, malvolio mælvˈOliˌO, titania tɪtˈAnjə, thisbe θˈɪzbi, pericles pˈɛɹəklˌiz
hercules hˈɜɹkjəlˌiz, catullus kətˈʌləs, boethius bOˈiθiəs, phaedrus fˈidɹəs, phaedo fˈidO, phaedra fˈidɹə, protagoras pɹOtˈæɡəɹəs, gorgias ɡˈɔɹʤiəs, timaeus tImˈiəs, critias kɹˈɪtiəs, crito kɹˈItO, meno mˈinO, theaetetus θˌiətˈitəs, euthyphro jˈuθɪfɹˌO, euthydemus jˌuθɪdˈiməs, thrasymachus θɹəsˈɪməkəs, glaucon ɡlˈɔkɑn, adeimantus ˌædImˈæntəs, polemarchus pˌɑləmˈɑɹkəs, cephalus sˈɛfələs, agathon ˈæɡəθˌɑn, alcibiades ˌælsɪbˈIədˌiz, xenophon zˈɛnəfˌɑn, diogenes dIˈɑʤənˌiz, philebus fIlˈibəs, cratylus kɹˈætɪləs, charmides kˈɑɹmɪdˌiz, callicles kˈæləklˌiz, simmias sˈɪmiəs, cebes sˈibiz, lysias lˈɪsiəs, isocrates Isˈɑkɹətˌiz, alcinous ælsˈɪnOəs, eumaeus jumˈiəs, antinous æntˈɪnOəs, eurymachus jʊɹˈɪməkəs, eurycleia jˌʊɹɪklˈiə, laocoon lAˈɑkOˌɑn, menelaus mˌɛnəlˈAəs, patroclus pətɹˈOkləs, nausicaa nɔsˈɪkAə, telemachus təlˈɛməkəs, calypso kəlˈɪpsO, circe sˈɜɹsi, polyphemus pˌɑlɪfˈiməs, tiresias tIɹˈisiəs, heracles hˈɛɹəklˌiz, heracleitus hˌɛɹəklˈItəs, theodorus θˌiədˈɔɹəs, pheidias fˈIdiəs, aurelius ɔɹˈiliəs, epictetus ˌɛpɪktˈitəs, suetonius swətˈOniəs, plutarch plˈutɑɹk, caesar sˈizəɹ, caligula kəlˈɪɡjələ, vercingetorix vˌɜɹsɪnʤˈɛtəɹɪks, hephaestus hɪfˈɛstəs, tutankhamun tˌutənkˈɑmən, akhenaten ˌækənˈɑtən, hatshepsut hætʃˈɛpsut, mycenaean mˌIsənˈiən, achaean əkˈiən, achaian əkˈIən, lacedaemon lˌæsədˈimən, zarathustra zˌæɹəθˈustɹə, nicomachean nˌIkOməkˈiən, socratic səkɹˈætɪk
valjean vælʒˈɑn, javert ʒəvˈɛɹ, cosette kOzˈɛt, fantine fɑntˈin, marius mˈæɹiəs, thenardier tənˈɑɹdiˌA, thenardiers tənˈɑɹdiˌAz, eponine ˈɛpənˌin, enjolras ˈɑnʒəlɹˌɑs, gavroche ɡævɹˈOʃ, fauchelevent fˌOʃləvˈɑn, gillenormand ʒˌilənɔɹmˈɑn, courfeyrac kˌʊɹfAɹˈæk, combeferre kˌɔmbəfˈɛɹ, pontmercy pˌɔnmɛɹsˈi, jondrette ʒɔndɹˈɛt, montfermeil mˌɔnfɛɹmˈA, montreuil mɔntɹˈY, digne dˈinjə, myriel mˌiɹiˈɛl, mabeuf məbˈʊf, dantes dɑntˈɛs, villefort vilfˈɔɹ, danglars dɑnɡlˈɑɹ, morrel mɔɹˈɛl, caderousse kˌædəɹˈus, morcerf mɔɹsˈɛɹf, noirtier nwˌɑɹtjˈA, debray dəbɹˈA, bertuccio bɛɹtˈuʧO, haydee hAdˈA, cristo kɹˈɪstO, meran mAɹˈɑn, barrois bɑɹwˈɑ, artagnan dɑɹtˈænjən, athos ˈæθɑs, porthos pˈɔɹtOs, aramis ˈæɹəmˌis, milady mɪlˈAdi, quasimodo kwˌɑzimˈOdO, esmeralda ˌɛzməɹˈældə, frollo fɹˈɔlO, passepartout pˌæspɑɹtˈu, bovary bˈOvəɹi, meursault mɜɹsˈO, swann swˈɑn, guermantes ɡɛɹmˈɑnt, defarge dəfˈɑɹʒ, manette mənˈɛt, darnay dˈɑɹnA, evremonde ˈɛvɹəmˌɔnd, bourienne bˌʊɹiˈɛn, lestrade ləstɹˈɑd, moriarty mˌɔɹiˈɑɹti, dupin dupˈæn, lupin lˈupɪn, helsing hˈɛlsɪŋ, renfield ɹˈɛnfild, clerval klɛɹvˈæl, waldman vˈɑldmən
raskolnikov ɹəskˈOlnɪkˌɔf, razumihin ɹˌɑzʊmˈikɪn, svidrigailov svˌɪdɹɪɡˈIlˌɔf, marmeladov mˌɑɹməlˈɑdəf, porfiry pɔɹfˈɪɹi, dounia dˈunjə, dunya dˈunjə, rodion ɹˌOdiˈOn, petrovitch pətɹˈOvɪʧ, petrovich pətɹˈOvɪʧ, ivanovna ɪvˈɑnəvnə, pulcheria pʊlkˈɛɹiə, alexandrovna ˌælɪɡzˈændɹəvnə, romanovna ɹOmˈɑnəvnə, pavlovna pˈɑvləvnə, petrovna pətɹˈOvnə, karamazov kˌæɹəmˈɑzˌɔf, alyosha ælˈOʃə, myshkin mˈɪʃkɪn, vronsky vɹˈɑnski, karenina kəɹˈɛnɪnə, oblonsky əblˈɑnski, levin lˈɛvɪn, bezukhov bɛzˈukˌɔf, bolkonsky bOlkˈɑnski, bolkonski bOlkˈɑnski, rostov ɹəstˈɔf, rostova ɹəstˈOvə, kutuzov kʊtˈuzˌɔf, denisov dɛnˈisˌɔf, dolokhov dˈɑləkˌɔf, kuragin kʊɹˈɑɡɪn, bagration bəɡɹˌɑtiˈOn, borodino bˌɔɹədˈinO, austerlitz ˈɔstəɹlɪts, onegin OnjˈAɡɪn, oblomov ˈɑbləmˌɔf, bazarov bəzˈɑɹˌɔf, zhivago ʒɪvˈɑɡO, samsa sˈæmsə, ashenbach ˈæʃənbˌɑk, buendia bwɛndˈiə, macondo məkˈɑndO, aureliano ˌWɹəljˈɑnO, dulcinea dˌʌlsɪnˈiə, rocinante ɹˌOsɪnˈænti
dalloway dˈælOwˌA, knightley nˈItli, trelawney tɹəlˈɔni, queequeg kwˈikwɛɡ, pequod pˈikwɑd, ishmael ˈɪʃmiəl, jurgis jˈɜɹɡɪs, ona ˈOnə, marija mɑɹˈijə, olenska Olˈɛnskə, shimerda ʃɪmˈɛɹdə, wolfsheim wˈʊlfʃIm, wolfshiem wˈʊlfʃIm, inglethorp ˈɪŋɡəlθˌɔɹp, legolas lˈɛɡəlˌɑs, aragorn ˈæɹəɡˌɔɹn, galadriel ɡəlˈædɹiəl, eowyn ˈAOwˌɪn, smaug smˈWɡ, sauron sˈWɹɑn, saruman sˈɑɹumˌɑn, tyrion tˈɪɹiən, cersei sˈɜɹsi, daenerys dənˈɛɹɪs, arya ˈɑɹjə, targaryen tɑɹɡˈɛɹiən, cthulhu kəθˈulu, lovecraft lˈʌvkɹæft, dejah dˈAʒə, barsoom bɑɹsˈum
yves ˈiv, saint-saens sˌænsˈɑns, xavier zˈAvjəɹ, bouvier bˈuviˌA, chevrolet ʃˌɛvɹəlˈA, citroen sˈɪtɹOən, peugeot puʒˈO, renault ɹənˈO, hermes hˈɜɹmiz, givenchy ʒˌivɑnʃˈi, porsche pˈɔɹʃə, nestle nˈɛsli, ikea Ikˈiə, linux lˈɪnəks, tolkien tˈOlkin, lewis lˈuɪs, thoreau θəɹˈO, du-bois dubˈYz/duːbˈYz, laurence lˈɔɹəns, mccarthy məkˈɑɹθi, coetzee kʊtsˈi, achebe əʧˈAbA, adichie ədˈiʧA, ngozi əŋɡˈOzi, soyinka ʃɔjˈɪŋkə, mandela mændˈɛlə, saavedra sɑvˈAdɹə, neruda nəɹˈudə, bolano bOlˈɑnjO, vargas vˈɑɹɡəs, llosa jˈOsə, zapata zəpˈɑtə, montezuma mˌɑntəzˈumə, pizarro pɪzˈɑɹO, cortes kɔɹtˈɛz, magellan məʤˈɛlən, vespucci vɛspˈuʧi, columbus kəlˈʌmbəs, genghis ɡˈɛŋɡɪs, tamerlane tˈæməɹlˌAn, saladin sˈælədɪn, avicenna ˌævɪsˈɛnə, averroes əvˈɛɹOˌiz, muhammad mʊhˈæməd, mohammedan mOhˈæmɪdən, quran kəɹˈɑn, koran kəɹˈɑn, eid ˈid, yahweh jˈɑwA, isaiah IzˈAə/IzˈIə, nehemiah nˌiəmˈIə, ezekiel ɪzˈikiəl, habakkuk həbˈækək, malachi mˈæləkˌI, leviticus lɪvˈɪtɪkəs, deuteronomy dˌutəɹˈɑnəmi/djˌuːtəɹˈɒnəmi, thessalonians θˌɛsəlˈOniənz, colossians kəlˈɑʃənz, philemon fIlˈimən
`;

/** Foreign words read the same in any sentence, in any case; accents removed. */
const WORDS = `
vis-a-vis vˌizəvˈi, tete-a-tete tˌAtətˈAt, d'etat dAtˈɑ, d'etre dˈɛtɹə, d'oeuvre dˈɜɹv, d'oeuvres dˈɜɹvz, d'hote dˈOt, d'affaires dəfˈɛɹ, c'est sˈA, n'est nˈA, qu'est kˈɛs, n'est-ce nˈɛs, raison ɹˈAzOn, creme kɹˈɛm, fraiche fɹˈɛʃ, bourgeoisie bˌʊɹʒwɑzˈi, bourgeois bʊɹʒwˈɑ, voila vwɑlˈɑ, merci mɛɹsˈi, bonjour bɔnʒˈʊɹ, bonsoir bɔnswˈɑɹ, adieu ədjˈu, oui wˈi, mademoiselle mˌædəmwəzˈɛl, messieurs mAsjˈɜɹz, mesdames mAdˈɑm, belle bˈɛl, epoque əpˈɑk, noblesse nOblˈɛs, oblige əblˈiʒ, arrondissement əɹˈɑndɪsmənt, boulevard bˈʊləvˌɑɹd, maitre mˈAtɹə, sommelier sˌʌməljˈA, roman-fleuve ɹOmˌɑnflˈʊv, fleur flˈɜɹ, coeur kˈɜɹ, peut-etre pʊtˈɛtɹə, trompe-l'oeil tɹˌɔmplˈY, mise-en-scene mˌizɑnsˈɛn, cul-de-sac kˈʌldəsˌæk, eau-de-cologne ˌOdəkəlˈOn, pied-a-terre pjˌAdətˈɛɹ, papier-mache pˌApəɹməʃˈA
grüezi ɡɹˈuətsi, gruezi ɡɹˈuətsi, danke dˈɑŋkə, bitte bˈɪtə, guten ɡˈutən, herr hˈɛɹ, frau fɹˈW, fraulein fɹˈYlIn, strasse ʃtɹˈɑsə, straße ʃtɹˈɑsə, bahnhofstrasse bˈɑnhOfʃtɹˌɑsə, bahnhofstraße bˈɑnhOfʃtɹˌɑsə, ubermensch ˈubəɹmˌɛnʃ, weltanschauung vˈɛltɑnʃˌWʊŋ, schadenfreude ʃˈɑdənfɹˌYdə, gesundheit ɡəzˈʊnthIt, wunderkind vˈʊndəɹkˌɪnd, doppelganger dˈɑpəlɡˌæŋəɹ, reich ɹˈIk, reichs ɹˈIks, autobahn ˈɔtəbˌɑn, nicht nˈɪkt, ich ˈɪk, und ˈʊnt
gracias ɡɹˈɑsiəs, amigo əmˈiɡO, amigos əmˈiɡOz, buenos bwˈAnOs, buenas bwˈAnəs, dias dˈiəs, noches nˈOʧAs, manana mənjˈɑnə, senor sAnjˈɔɹ, senora sAnjˈɔɹə, senorita sˌAnjəɹˈitə, hola ˈOlə, vamos vˈɑmOs, muchacho muʧˈɑʧO, hidalgo hɪdˈælɡO, hacienda hˌɑsiˈɛndə
prego pɹˈAɡO, grazie ɡɹˈɑtsiA, signor sinjˈɔɹ, signora sinjˈɔɹə, signorina sˌinjəɹˈinə, buongiorno bwˌɔnʤˈɔɹnO, ciao ʧˈW, cosi kOzˈi, dolce dˈOlʧA, chiaroscuro kiˌɑɹəskˈʊɹO, palazzo pəlˈɑtsO, piazza piˈɑtsə, gnocchi njˈOki, bruschetta bɹuskˈɛtə
cogito kˈɑɡɪtˌO, sine sˈɪnA, qua kwˈɑ, nil nˈɪl, viz vˈɪz, cit sˈɪt, mea mˈAə, culpa kˈʊlpə, magnum mˈæɡnəm, homo hˈOmO, sapiens sˈApiənz, ipso ˈɪpsO, facto fˈæktO, ergo ˈɜɹɡO, vino vˈinO, veritas vˈɛɹɪtˌɑs
`;

/** Whole phrases, word by word; as single words some of these are English ("vie", "a", "sine"). */
const PHRASES = `
c'est la vie|sˈA lɑ vˈi
n'est-ce pas|nˌɛs pˈɑ
au revoir|ˌO ɹəvwˈɑɹ
bon voyage|bˌɔn vwɑjˈɑʒ
bon appetit|bˌɔn ˌæpətˈi
bon vivant|bˌɔn vivˈɑnt
bon mot|bˌɔn mˈO
mon ami|mˌɔn ɑmˈi
mon amie|mˌɔn ɑmˈi
mon dieu|mˌɔn djˈu
ma cherie|mɑ ʃɛɹˈi
fait accompli|fˌɛt ækɑmplˈi
coup de grace|kˌu də ɡɹˈɑs
coup de theatre|kˌu də tAˈɑtɹə
deja vu|dˌAʒɑ vˈu
enfant terrible|ɑnfˌɑn tɛɹˈiblə
femme fatale|fˌɛm fətˈæl
fin de siecle|fˌæn də sjˈɛklə
haute couture|ˌOt kutˈʊɹ
haute cuisine|ˌOt kwɪzˈin
nom de plume|nˌɑm də plˈum
nom de guerre|nˌɑm də ɡˈɛɹ
objet d'art|ˌɔbʒA dˈɑɹ
esprit de corps|ɛspɹˌi də kˈɔɹ
hors de combat|ˌɔɹ də kɔmbˈɑ
pas de deux|pˌɑ də dˈu
piece de resistance|pjˌɛs də ɹəzˌistˈɑns
tour de force|tˌʊɹ də fˈɔɹs
eau de cologne|ˌO də kəlˈOn
eau de toilette|ˌO də twɑlˈɛt
eau de parfum|ˌO də pɑɹfˈʌm
chef d'oeuvre|ʃA dˈɜɹvɹə
table d'hote|tˌɑbᵊl dˈOt
a la carte|ˌɑ lɑ kˈɑɹt
a la mode|ˌɑ lɑ mˈOd
sang froid|sˌɑn fɹwˈɑ
sans souci|sˌɑn susˈi
double entendre|dˌubᵊl ɑntˈɑndɹə
rue de rivoli|ɹˌu də ɹˈivəli
place de la concorde|plˌɑs də lɑ kɔnkˈɔɹd
quai d'orsay|kˌA dɔɹsˈA
ancien regime|ɑnsjˌæn ɹAʒˈim
petit bourgeois|pˌɛti bʊɹʒwˈɑ
vive la france|vˌiv lɑ fɹˈɑns
unter den linden|ˌʊntəɹ dAn lˈɪndən
mein kampf|mˌIn kˈɑmpf
mein herr|mˌIn hˈɛɹ
mein gott|mˌIn ɡˈɔt
guten tag|ɡˌutən tˈɑɡ
guten morgen|ɡˌutən mˈɔɹɡən
auf wiedersehen|Wf vˈidəɹzˌAən
al dente|æl dˈɛntA
la dolce vita|lɑ dˌOlʧA vˈitə
mamma mia|mˌɑmə mˈiə
prima donna|pɹˌimə dˈɑnə
hasta la vista|ˌɑstə lɑ vˈistə
hasta manana|ˌɑstə mənjˈɑnə
mi amigo|mi əmˈiɡO
por favor|pˌɔɹ fəvˈɔɹ
que sera sera|kˌA səɹˌɑ səɹˈɑ
carpe diem|kˌɑɹpA dˈiˌɛm
vice versa|vˌIsə vˈɜɹsə
deus ex machina|dˌAəs ˌɛks mˈɑkɪnə
et tu brute|ɛt tˌu bɹˈutA
et tu|ɛt tˈu
in situ|ɪn sˈItu
in medias res|ɪn mˌidiəs ɹˈAs
in loco parentis|ɪn lˌOkO pəɹˈɛntɪs
sine qua non|sˌɪnA kwɑ nˈOn
sine die|sˌInɪ dˈIi
a priori|ˌA pɹiˈɔɹi
a posteriori|ˌA pɑstˌɪɹiˈɔɹi
pro bono|pɹˌO bˈOnO
pro forma|pɹˌO fˈɔɹmə
pro rata|pɹˌO ɹˈɑtə
bona fide|bˌOnə fˈId
bona fides|bˌOnə fˈIdiz
habeas corpus|hˌAbiəs kˈɔɹpəs
persona non grata|pəɹsˌOnə nˌɑn ɡɹˈɑtə
alter ego|ˌɔltəɹ ˈiɡO
alma mater|ˌælmə mˈɑtəɹ
caveat emptor|kˌæviɑt ˈɛmptɔɹ
cogito ergo sum|kˌɑɡɪtO ˌɜɹɡO sˈʊm
veni vidi vici|vˌAni vˌidi vˈiʧi
memento mori|məmˌɛntO mˈɔɹi
modus operandi|mˌOdəs ˌɑpəɹˈændi
modus vivendi|mˌOdəs vɪvˈɛndi
magnum opus|mˌæɡnəm ˈOpəs
non sequitur|nˌɑn sˈɛkwɪtəɹ
terra incognita|tˌɛɹə ˌɪnkɑɡnˈitə
terra firma|tˌɛɹə fˈɜɹmə
rigor mortis|ɹˌɪɡəɹ mˈɔɹtɪs
annus mirabilis|ˌænəs mɪɹˈɑbɪlɪs
anno domini|ˌænO dˈɑmɪnˌi
prima facie|pɹˌImə fˈAʃi
compos mentis|kˌɑmpəs mˈɛntɪs
hoi polloi|hˌY pəlˈY
`;
let phrases: Map<string, readonly (readonly [words: string[], sounds: string[]])[]> | null = null;
/** The phrase starting at word k (lower case, accents removed): the sounds of its words, or null. */
export function phraseSounds(words: readonly string[], k: number, gb: boolean): string[] | null {
  if (!phrases) {
    const all = new Map<string, [string[], string[]][]>();
    for (const line of PHRASES.trim().split("\n")) {
      const [text, ph] = line.split("|").map((x) => x.split(" "));
      all.set(text[0], [...(all.get(text[0]) ?? []), [text, ph]]);
    }
    for (const list of all.values()) list.sort((a, b) => b[0].length - a[0].length);
    phrases = all;
  }
  for (const [text, ph] of phrases.get(words[k]) ?? []) if (text.every((w, j) => words[k + j] === w)) return gb ? ph.map(toBritish) : ph;
  return null;
}

function parse(list: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of list.split(/[,\n]+/)) {
    const [k, ph] = e.trim().split(" ");
    if (k && ph) map.set(k, ph);
  }
  return map;
}
const accented = (hit: string | undefined, gb: boolean): string | null => {
  if (!hit) return null;
  const [us, british] = hit.split("/");
  return gb ? (british ?? toBritish(us)) : us;
};

let foreignWords: Map<string, string> | null = null;
/** Key: lower case, accents removed. */
export function foreignWord(key: string, gb: boolean): string | null {
  foreignWords ??= parse(WORDS);
  return accented(foreignWords.get(key), gb);
}

let table: Map<string, string> | null = null;
/** Key: lower case, accents removed. */
export function nameSound(key: string, gb: boolean): string | null {
  table ??= parse(TABLE);
  return accented(table.get(key), gb);
}
